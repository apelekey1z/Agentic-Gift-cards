import { randomBytes } from "node:crypto";

export interface Card {
  sku: string;
  name: string;
  priceUsd: number;
}

/** Demo catalogue. Prices are in testnet USDC. */
export const CATALOG: readonly Card[] = [
  { sku: "psn-10", name: "PlayStation Store $10", priceUsd: 10 },
  { sku: "xbox-15", name: "Xbox $15", priceUsd: 15 },
  { sku: "steam-20", name: "Steam $20", priceUsd: 20 },
  { sku: "psn-50", name: "PlayStation Store $50", priceUsd: 50 },
];

/** Codes are fake and say so: they cannot be redeemed anywhere. */
export function demoCode(card: Card): string {
  const random = randomBytes(4).toString("hex").toUpperCase();
  return `DEMO-${card.sku.toUpperCase()}-${random}-NOT-REAL`;
}
