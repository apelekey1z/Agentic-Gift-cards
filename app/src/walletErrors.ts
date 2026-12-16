import { humanizeEvents, type xdr } from "@stellar/stellar-sdk";

/** Plain words for the contract's error codes (see `WalletError` in the contract). */
export const WALLET_ERRORS: Readonly<Record<number, string>> = {
  1: "this agent has no access to the wallet",
  2: "exactly one signature is expected",
  3: "agents may only pay with the approved token",
  4: "over the limit for one payment",
  5: "over the daily limit",
  6: "this shop is not on the approved list",
  7: "the agent's access has expired",
  8: "the policy is not valid",
  9: "the payer is not this wallet",
  10: "the amount is not valid",
};

export class WalletRefusedError extends Error {
  readonly reason: string;

  constructor(readonly code: number) {
    const reason = WALLET_ERRORS[code] ?? "unknown reason";
    super(`Wallet refused: ${reason} (contract error #${code})`);
    this.reason = reason;
    this.name = "WalletRefusedError";
  }
}

/** Finds the error code that `wallet` itself raised in a transaction's diagnostic events. */
export function walletErrorCode(events: xdr.DiagnosticEvent[], wallet: string): number | undefined {
  for (const raw of events) {
    const [event] = humanizeEvents([raw]);
    if (event?.contractId !== wallet || event.topics[0] !== "error") continue;
    const error = event.topics[1] as { type?: string; code?: number } | undefined;
    if (error?.type === "contract" && typeof error.code === "number") return error.code;
  }
  return undefined;
}
