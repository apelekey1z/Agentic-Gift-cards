import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express, { type Express } from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import type { FacilitatorClient, RouteConfig } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as FacilitatorScheme } from "@x402/stellar/exact/facilitator";
import { ExactStellarScheme as ServerScheme } from "@x402/stellar/exact/server";
import { CATALOG, demoCode } from "./catalog.js";
import { NETWORK, RPC_URL, STORE_PORT } from "./config.js";

export interface StoreConfig {
  /** Account that receives the payments. */
  merchant: string;
  /** Testnet key that submits payments and covers the network fee. */
  facilitatorSecret: string;
}

/** Verifies and settles payments inside this process, so no API key is needed. */
function localFacilitator(secret: string): FacilitatorClient {
  const facilitator = new x402Facilitator().register(
    NETWORK,
    new FacilitatorScheme([createEd25519Signer(secret, NETWORK)], {
      rpcConfig: { url: RPC_URL },
      // Checking a contract wallet costs more than a plain account signature.
      maxTransactionFeeStroops: 2_000_000,
    }),
  );
  return {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => facilitator.settle(payload, requirements),
    getSupported: async () =>
      facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>,
  };
}

export function createStore(config: StoreConfig): Express {
  const app = express();
  app.disable("x-powered-by");

  app.get("/catalog", (_req, res) => {
    res.json({ currency: "USDC", network: NETWORK, cards: CATALOG });
  });

  const routes: Record<string, RouteConfig> = {};
  for (const card of CATALOG) {
    routes[`POST /buy/${card.sku}`] = {
      accepts: {
        scheme: "exact",
        network: NETWORK,
        payTo: config.merchant,
        price: `$${card.priceUsd}`,
        maxTimeoutSeconds: 60,
      },
      description: `${card.name} (demo code)`,
      mimeType: "application/json",
    };
  }
  const resourceServer = new x402ResourceServer(localFacilitator(config.facilitatorSecret)).register(
    NETWORK,
    new ServerScheme(),
  );
  app.use(paymentMiddleware(routes, resourceServer));

  // The middleware holds this response back until the payment has settled.
  for (const card of CATALOG) {
    app.post(`/buy/${card.sku}`, (_req, res) => {
      res.json({ orderId: randomUUID(), card: card.name, code: demoCode(card) });
    });
  }
  return app;
}

export function startStore(config: StoreConfig, port = STORE_PORT): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createStore(config).listen(port, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}
