import {
  Account,
  Address,
  nativeToScVal,
  Operation,
  rpc,
  TransactionBuilder,
  type Keypair,
  type xdr,
} from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, READ_ONLY_ACCOUNT, USDC_CONTRACT } from "./config.js";
import { server } from "./chain.js";
import { authorizeWith } from "./walletSigner.js";
import { walletErrorCode } from "./walletErrors.js";

export interface Transfer {
  wallet: string;
  to: string;
  amount: bigint;
}

/** Builds a USDC transfer out of the wallet. */
export function buildTransfer(
  { wallet, to, amount }: Transfer,
  options: { source?: Account; auth?: xdr.SorobanAuthorizationEntry[]; data?: xdr.SorobanTransactionData } = {},
) {
  const source = options.source ?? new Account(READ_ONLY_ACCOUNT, "0");
  const builder = new TransactionBuilder(source, { fee: "1000", networkPassphrase: NETWORK_PASSPHRASE });
  if (options.data) builder.setSorobanData(options.data);
  return builder
    .addOperation(
      Operation.invokeContractFunction({
        contract: USDC_CONTRACT,
        function: "transfer",
        args: [
          Address.fromString(wallet).toScVal(),
          Address.fromString(to).toScVal(),
          nativeToScVal(amount, { type: "i128" }),
        ],
        auth: options.auth,
      }),
    )
    .setTimeout(60)
    .build();
}

/** Simulates the transfer unsigned, then signs what the wallet must approve. */
export async function signTransfer(transfer: Transfer, key: Keypair) {
  const draft = await server.simulateTransaction(buildTransfer(transfer));
  if (!rpc.Api.isSimulationSuccess(draft)) throw new Error(`Transfer cannot be prepared: ${draft.error}`);
  const validUntil = (await server.getLatestLedger()).sequence + 60;
  const authorize = authorizeWith(key);
  const auth = await Promise.all(
    (draft.result?.auth ?? []).map((entry) => authorize(entry, key, validUntil, NETWORK_PASSPHRASE)),
  );
  return { auth, draft };
}

/** Asks the network, without paying, whether the wallet refuses a transfer and why. */
export async function refusalCode(transfer: Transfer, key: Keypair): Promise<number | undefined> {
  const { auth } = await signTransfer(transfer, key);
  const sim = await server.simulateTransaction(buildTransfer(transfer, { auth }));
  return rpc.Api.isSimulationError(sim) ? walletErrorCode(sim.events, transfer.wallet) : undefined;
}
