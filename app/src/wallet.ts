import { readFileSync } from "node:fs";
import { contract, hash, Keypair, Operation } from "@stellar/stellar-sdk";
import {
  buyUsdc,
  fundWithFriendbot,
  sendAsOwner,
  server,
  submitSoroban,
  transferUsdc,
  trustUsdc,
  walletClient,
  walletStatus,
} from "./chain.js";
import { formatUsdc, NETWORK_PASSPHRASE, rawPublicKey, RPC_URL, txUrl, usdc, USDC_CONTRACT, WASM_PATH } from "./config.js";
import type { Roles } from "./state.js";

const LIMITS = { perPayment: 25, perDay: 40, days: 7 };

async function deployWallet(owner: Keypair): Promise<string> {
  const wasm = readFileSync(WASM_PATH);
  await submitSoroban(owner, Operation.uploadContractWasm({ wasm }));
  const deployTx = await contract.Client.deploy(
    { owner: rawPublicKey(owner.publicKey()) },
    {
      wasmHash: hash(wasm),
      networkPassphrase: NETWORK_PASSPHRASE,
      rpcUrl: RPC_URL,
      publicKey: owner.publicKey(),
      ...contract.basicNodeSigner(owner, NETWORK_PASSPHRASE),
    },
  );
  return (await deployTx.signAndSend()).result.options.contractId;
}

/** Creates throwaway accounts, a funded wallet and one agent with limits. */
export async function setUp(log: (line: string) => void): Promise<Roles> {
  const owner = Keypair.random();
  const agent = Keypair.random();
  const facilitator = Keypair.random();
  const merchant = Keypair.random();

  log("Creating throwaway testnet accounts");
  await Promise.all([owner, facilitator, merchant].map((k) => fundWithFriendbot(k.publicKey())));
  await Promise.all([trustUsdc(owner), trustUsdc(merchant)]);
  await buyUsdc(owner, "100", "2000");

  const createdLedger = (await server.getLatestLedger()).sequence;
  const wallet = await deployWallet(owner);
  log(`Wallet contract deployed: ${wallet}`);

  log(`100 USDC moved into the wallet: ${txUrl(await transferUsdc(owner, wallet, usdc(100)))}`);

  const granted = await grantAgent(wallet, owner, agent.publicKey(), merchant.publicKey());
  log(`Agent limits set on-chain: ${txUrl(granted)}`);
  log(`$${LIMITS.perPayment} per payment, $${LIMITS.perDay} per day, one approved shop, ${LIMITS.days} days`);

  return {
    owner: { wallet, secret: owner.secret(), agentPublicKey: agent.publicKey(), createdLedger },
    agent: { wallet, secret: agent.secret() },
    store: { merchant: merchant.publicKey(), facilitatorSecret: facilitator.secret() },
  };
}

/** Gives an agent key the standard limits, starting now. Returns the transaction hash. */
export async function grantAgent(
  wallet: string,
  owner: Keypair,
  agentPublicKey: string,
  merchant: string,
): Promise<string> {
  const client = await walletClient(wallet, owner);
  const tx = await client.set_agent({
    agent: rawPublicKey(agentPublicKey),
    policy: {
      token: USDC_CONTRACT,
      max_per_payment: usdc(LIMITS.perPayment),
      max_per_day: usdc(LIMITS.perDay),
      merchants: [merchant],
      expires_at: BigInt(Math.floor(Date.now() / 1000) + LIMITS.days * 86_400),
    },
  });
  return sendAsOwner(tx, wallet, owner);
}

/** Removes the agent's access at once. Returns the transaction hash. */
export async function revokeAgent(wallet: string, owner: Keypair, agentPublicKey: string): Promise<string> {
  const client = await walletClient(wallet, owner);
  return sendAsOwner(await client.revoke_agent({ agent: rawPublicKey(agentPublicKey) }), wallet, owner);
}

/** The wallet's balance and the agent's limits, in plain words. */
export async function describeWallet(wallet: string, agentPublicKey: string): Promise<string> {
  const { balance, policy, spentToday } = await walletStatus(wallet, agentPublicKey);
  const lines = [`Wallet ${wallet}`, `Balance: $${formatUsdc(balance)}`];
  if (!policy) return [...lines, "Agent access: none (never granted, or revoked)"].join("\n");
  return [
    ...lines,
    `Limit per payment: $${formatUsdc(policy.max_per_payment)}`,
    `Spent today: $${formatUsdc(spentToday)} of $${formatUsdc(policy.max_per_day)}`,
    `Approved shops: ${policy.merchants.join(", ")}`,
    `Access ends: ${new Date(Number(policy.expires_at) * 1000).toISOString()}`,
  ].join("\n");
}
