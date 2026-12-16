import type { Keypair } from "@stellar/stellar-sdk";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import type { Card } from "./catalog.js";
import { NETWORK, RPC_URL } from "./config.js";
import { refusalCode } from "./transfer.js";
import { WalletRefusedError } from "./walletErrors.js";
import { walletSigner } from "./walletSigner.js";

export interface Purchase {
  orderId: string;
  card: string;
  code: string;
  transaction: string;
}

/** Shops for gift cards and pays over x402 from the wallet contract. */
export class ShoppingAgent {
  private readonly pay: typeof fetch;

  constructor(
    private readonly storeUrl: string,
    wallet: string,
    key: Keypair,
  ) {
    const client = new x402Client()
      .register(NETWORK, new ExactStellarScheme(walletSigner(wallet, key), { url: RPC_URL }))
      // The limits that matter are in the wallet contract, not in this process.
      .setSpendControls({ maxAmountPerPayment: false })
      // x402 only says that authorization failed, so ask the wallet for its reason.
      .onPaymentCreationFailure(async ({ selectedRequirements: { payTo, amount } }) => {
        const code = await refusalCode({ wallet, to: payTo, amount: BigInt(amount) }, key);
        if (code !== undefined) throw new WalletRefusedError(code);
      });
    this.pay = wrapFetchWithPayment(fetch, client) as typeof fetch;
  }

  async catalog(): Promise<Card[]> {
    const res = await fetch(`${this.storeUrl}/catalog`).catch((cause: unknown) => {
      throw new Error(`Cannot reach the store at ${this.storeUrl}. Is \`npm run store\` running?`, { cause });
    });
    if (!res.ok) throw new Error(`Store returned HTTP ${res.status}`);
    return ((await res.json()) as { cards: Card[] }).cards;
  }

  /** Throws `WalletRefusedError` when the purchase breaks the owner's limits. */
  async buy(sku: string): Promise<Purchase> {
    const cards = await this.catalog();
    if (!cards.some((card) => card.sku === sku)) throw new Error(`The store does not sell "${sku}"`);

    let res: Response;
    try {
      res = await this.pay(`${this.storeUrl}/buy/${encodeURIComponent(sku)}`, { method: "POST" });
    } catch (error) {
      if (error instanceof Error && error.cause instanceof WalletRefusedError) throw error.cause;
      throw error;
    }
    const receipt = res.headers.get("PAYMENT-RESPONSE");
    if (!res.ok || !receipt) {
      throw new Error(`Payment did not complete (HTTP ${res.status}): ${await res.text()}`);
    }
    const { transaction } = decodePaymentResponseHeader(receipt);
    return { ...((await res.json()) as Omit<Purchase, "transaction">), transaction };
  }
}
