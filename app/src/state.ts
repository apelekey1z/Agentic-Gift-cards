import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "./config.js";

/**
 * Throwaway testnet keys, one git-ignored file per role, readable only by you.
 * Each process loads its own role, so the agent never holds the owner's key.
 */
export interface Roles {
  /** `createdLedger` is where the wallet's history starts. */
  owner: { wallet: string; secret: string; agentPublicKey: string; createdLedger: number };
  agent: { wallet: string; secret: string };
  store: { merchant: string; facilitatorSecret: string };
}

export const isSetUp = (): boolean => existsSync(join(STATE_DIR, "owner.json"));

export function load<R extends keyof Roles>(role: R): Roles[R] {
  try {
    return JSON.parse(readFileSync(join(STATE_DIR, `${role}.json`), "utf8")) as Roles[R];
  } catch {
    throw new Error("No testnet setup found. Run `npm run setup` first.");
  }
}

export function saveAll(roles: Roles): void {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  for (const [role, value] of Object.entries(roles)) {
    writeFileSync(join(STATE_DIR, `${role}.json`), JSON.stringify(value, null, 2), { mode: 0o600 });
  }
}
