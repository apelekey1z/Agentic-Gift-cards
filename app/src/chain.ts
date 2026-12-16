import { setTimeout } from "node:timers/promises";
import {
  Account,
  Address,
  BASE_FEE,
  contract,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  Asset,
  type Keypair,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import {
  FRIENDBOT_URL,
  NETWORK_PASSPHRASE,
  READ_ONLY_ACCOUNT,
  RPC_URL,
  USDC_ASSET,
  USDC_CONTRACT,
  rawPublicKey,
} from "./config.js";
import { authorizeWith } from "./walletSigner.js";

export const server = new rpc.Server(RPC_URL);

/** Creates a testnet account and waits until the RPC server can see it. */
export async function fundWithFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot could not fund ${publicKey}: HTTP ${res.status}`);
  for (let attempt = 0; attempt < 30; attempt++) {
    const seen = await server.getAccount(publicKey).then(
      () => true,
      () => false,
    );
    if (seen) return;
    await setTimeout(1000);
  }
  throw new Error(`The RPC server does not show the new account ${publicKey}`);
}

/** Signs, sends and waits for a transaction. */
async function submit(signer: Keypair, tx: Transaction) {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`Transaction not accepted (${sent.status}): ${sent.hash}`);
  const result = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash} ended as ${result.status}`);
  }
  return { hash: sent.hash, returnValue: result.returnValue };
}

async function build(signer: Keypair, operation: xdr.Operation, fee: string): Promise<Transaction> {
  return new TransactionBuilder(await server.getAccount(signer.publicKey()), {
    fee,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
}

async function submitClassic(signer: Keypair, operation: xdr.Operation): Promise<string> {
  return (await submit(signer, await build(signer, operation, String(Number(BASE_FEE) * 10)))).hash;
}

/** Simulates, signs, sends and waits for one Soroban operation. */
export async function submitSoroban(signer: Keypair, operation: xdr.Operation) {
  return submit(signer, await server.prepareTransaction(await build(signer, operation, BASE_FEE)));
}

/** Adds a USDC trustline. */
export function trustUsdc(signer: Keypair): Promise<string> {
  return submitClassic(signer, Operation.changeTrust({ asset: USDC_ASSET }));
}

/** Buys an exact amount of testnet USDC with testnet XLM on the built-in exchange. */
export function buyUsdc(signer: Keypair, amount: string, maxXlm: string): Promise<string> {
  return submitClassic(
    signer,
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: maxXlm,
      destination: signer.publicKey(),
      destAsset: USDC_ASSET,
      destAmount: amount,
    }),
  );
}

export async function transferUsdc(from: Keypair, to: string, amount: bigint): Promise<string> {
  const { hash } = await submitSoroban(
    from,
    Operation.invokeContractFunction({
      contract: USDC_CONTRACT,
      function: "transfer",
      args: [
        Address.fromString(from.publicKey()).toScVal(),
        Address.fromString(to).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ],
    }),
  );
  return hash;
}

export async function usdcBalance(address: string): Promise<bigint> {
  const source = new Account(READ_ONLY_ACCOUNT, "0");
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      Operation.invokeContractFunction({
        contract: USDC_CONTRACT,
        function: "balance",
        args: [Address.fromString(address).toScVal()],
      }),
    )
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error("Could not read the USDC balance");
  return BigInt(scValToNative(sim.result.retval));
}

export interface Policy {
  token: string;
  max_per_payment: bigint;
  max_per_day: bigint;
  merchants: string[];
  expires_at: bigint;
}

interface WalletMethods {
  set_agent(args: { agent: Buffer; policy: Policy }): Promise<contract.AssembledTransaction<unknown>>;
  revoke_agent(args: { agent: Buffer }): Promise<contract.AssembledTransaction<unknown>>;
  agent_policy(args: { agent: Buffer }): Promise<contract.AssembledTransaction<Policy | undefined>>;
  spent_today(args: { agent: Buffer }): Promise<contract.AssembledTransaction<bigint>>;
}

/** Connects to a wallet contract. Reading needs no payer; changing it does. */
export async function walletClient(wallet: string, payer?: Keypair) {
  const client = await contract.Client.from({
    contractId: wallet,
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    ...(payer && {
      publicKey: payer.publicKey(),
      ...contract.basicNodeSigner(payer, NETWORK_PASSPHRASE),
    }),
  });
  return client as unknown as contract.Client & WalletMethods;
}

export interface WalletStatus {
  balance: bigint;
  spentToday: bigint;
  /** Undefined when the key has no access, for example after it was revoked. */
  policy: Policy | undefined;
}

export async function walletStatus(wallet: string, agentPublicKey: string): Promise<WalletStatus> {
  const client = await walletClient(wallet);
  const agent = rawPublicKey(agentPublicKey);
  const [balance, policy, spent] = await Promise.all([
    usdcBalance(wallet),
    client.agent_policy({ agent }),
    client.spent_today({ agent }),
  ]);
  return { balance, policy: policy.result ?? undefined, spentToday: spent.result };
}

/** Approves a wallet admin call with the owner key, then sends it. */
export async function sendAsOwner(
  tx: contract.AssembledTransaction<unknown>,
  wallet: string,
  owner: Keypair,
): Promise<string> {
  await tx.signAuthEntries({ address: wallet, authorizeEntry: authorizeWith(owner) });
  // Simulate again so the footprint includes what `__check_auth` reads.
  await tx.simulate();
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash;
  if (!hash) throw new Error("The wallet transaction was not sent");
  return hash;
}
