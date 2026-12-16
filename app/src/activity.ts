import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Address, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import type { Purchase, ShoppingAgent } from "./agent.js";
import { CATALOG } from "./catalog.js";
import { server } from "./chain.js";
import { STATE_DIR, USDC_CONTRACT } from "./config.js";
import { WalletRefusedError } from "./walletErrors.js";

/**
 * Two sources, because neither has the whole story:
 * - Payments come from the ledger, so a hijacked agent cannot hide one.
 * - Refusals are stopped before the ledger, so the agent's side notes them here.
 */
export interface Note {
  at: string;
  wallet: string;
  kind: "bought" | "refused" | "blocked";
  text: string;
  transaction?: string;
}

export interface Payment {
  at: string;
  amount: bigint;
  transaction: string;
}

const LOG_PATH = join(STATE_DIR, "activity.jsonl");

export function record(note: Omit<Note, "at">): void {
  appendFileSync(LOG_PATH, `${JSON.stringify({ at: new Date().toISOString(), ...note })}\n`, { mode: 0o600 });
}

export function readNotes(wallet: string): Note[] {
  let text: string;
  try {
    text = readFileSync(LOG_PATH, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Note)
    .filter((note) => note.wallet === wallet);
}

/** Buys a card and notes the result. The code itself is never written down. */
export async function buyAndRecord(agent: ShoppingAgent, wallet: string, sku: string): Promise<Purchase> {
  try {
    const purchase = await agent.buy(sku);
    record({ wallet, kind: "bought", text: purchase.card, transaction: purchase.transaction });
    return purchase;
  } catch (error) {
    if (error instanceof WalletRefusedError) {
      const card = CATALOG.find((item) => item.sku === sku)?.name ?? sku;
      record({ wallet, kind: "refused", text: `${card}: ${error.reason}` });
    }
    throw error;
  }
}

/** Follows USDC leaving the wallet, reading only new ledgers on each call. */
export class PaymentFeed {
  private readonly payments: Payment[] = [];
  private cursor: string | undefined;
  private running: Promise<Payment[]> | undefined;

  constructor(
    private readonly wallet: string,
    private readonly startLedger: number,
  ) {}

  /** Newest last. Calls that overlap share one read. */
  update(): Promise<Payment[]> {
    this.running ??= this.read().finally(() => (this.running = undefined));
    return this.running;
  }

  private async read(): Promise<Payment[]> {
    const filters: rpc.Api.EventFilter[] = [
      {
        type: "contract",
        contractIds: [USDC_CONTRACT],
        topics: [
          [
            nativeToScVal("transfer", { type: "symbol" }).toXdr("base64"),
            Address.fromString(this.wallet).toScVal().toXdr("base64"),
            "*",
            "*",
          ],
        ],
      },
    ];
    // Each reply covers a limited range of ledgers, so follow the cursor to the newest one.
    for (;;) {
      const page = await server.getEvents(
        this.cursor
          ? { filters, cursor: this.cursor }
          : { filters, startLedger: Math.max(this.startLedger, (await server.getHealth()).oldestLedger) },
      );
      for (const event of page.events) {
        this.payments.push({
          at: event.ledgerClosedAt,
          amount: BigInt(scValToNative(event.value)),
          transaction: event.txHash,
        });
      }
      const moved = page.cursor !== this.cursor;
      this.cursor = page.cursor;
      if (!moved || cursorLedger(page.cursor) >= page.latestLedger) return this.payments;
    }
  }
}

/** The ledger a cursor points at: the high 32 bits of its first part. */
function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0] ?? "0") >> 32n);
}
