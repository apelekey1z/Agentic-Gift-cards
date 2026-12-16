import { SorobanDataBuilder, type Keypair, type xdr } from "@stellar/stellar-sdk";
import { server, walletClient } from "./chain.js";
import { rawPublicKey } from "./config.js";
import { buildTransfer, signTransfer, type Transfer } from "./transfer.js";
import { walletErrorCode } from "./walletErrors.js";

export interface AttackResult {
  hash: string;
  status: string;
  /** The wallet's own error code, read from the failed transaction. */
  errorCode: number | undefined;
}

/**
 * Plays a hijacked agent: it holds a valid agent key, ignores the store and
 * every client-side check, and pushes a transfer straight to the network.
 *
 * Honest clients stop at simulation, so a refused payment normally never
 * reaches the ledger. This forces one there, to show the contract refuses it.
 */
export async function forceTransfer(
  transfer: Transfer,
  agent: Keypair,
  feePayer: Keypair,
): Promise<AttackResult> {
  // Unsigned, the payment simulates fine: the wallet is not asked yet.
  const { auth, draft } = await signTransfer(transfer, agent);

  // A transaction must declare the ledger entries it touches. These two reads
  // touch the same entries as the wallet's check: its code, the policy, the daily total.
  const client = await walletClient(transfer.wallet);
  const key = { agent: rawPublicKey(agent.publicKey()) };
  const checks = await Promise.all([client.agent_policy(key), client.spent_today(key)]);

  const writes = new Map<string, xdr.LedgerKey>();
  const reads = new Map<string, xdr.LedgerKey>();
  const footprints = [
    draft.transactionData,
    ...checks.map((check) => new SorobanDataBuilder(check.simulationData.transactionData)),
  ];
  for (const footprint of footprints) {
    for (const entry of footprint.getReadWrite()) writes.set(entry.toXdr("base64"), entry);
    for (const entry of footprint.getReadOnly()) reads.set(entry.toXdr("base64"), entry);
  }
  for (const id of writes.keys()) reads.delete(id);
  const data = new SorobanDataBuilder()
    .setFootprint([...reads.values()], [...writes.values()])
    .setResources(20_000_000, 100_000, 20_000)
    .setResourceFee(20_000_000n)
    .build();

  const tx = buildTransfer(transfer, {
    source: await server.getAccount(feePayer.publicKey()),
    auth,
    data,
  });
  tx.sign(feePayer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`The network did not accept the transaction: ${sent.status}`);
  const result = await server.pollTransaction(sent.hash, { attempts: 30 });
  const events = "diagnosticEventsXdr" in result ? (result.diagnosticEventsXdr ?? []) : [];
  return { hash: sent.hash, status: result.status, errorCode: walletErrorCode(events, transfer.wallet) };
}
