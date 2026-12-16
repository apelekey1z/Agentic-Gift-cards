import { Keypair } from "@stellar/stellar-sdk";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { buyAndRecord, PaymentFeed, readNotes, record } from "./activity.js";
import { ShoppingAgent } from "./agent.js";
import { forceTransfer } from "./attack.js";
import { CATALOG } from "./catalog.js";
import { walletStatus } from "./chain.js";
import { DASHBOARD_PORT, formatUsdc, PUBLIC_DIR, STORE_PORT, txUrl, usdc } from "./config.js";
import { isSetUp, load, saveAll } from "./state.js";
import { startStore } from "./store.js";
import { grantAgent, revokeAgent, setUp } from "./wallet.js";
import { WALLET_ERRORS, WalletRefusedError } from "./walletErrors.js";

/**
 * The owner's page, plus buttons that play the agent so you can try it without
 * an AI app. It holds every key, so it listens on this computer only.
 */
const ATTACK_USD = 50;
const HOSTS = [`localhost:${DASHBOARD_PORT}`, `127.0.0.1:${DASHBOARD_PORT}`];

if (!isSetUp()) {
  console.log("First run: creating a testnet wallet (about a minute)");
  saveAll(await setUp((line) => console.log(`  ${line}`)));
}
const { wallet, agentPublicKey, createdLedger, ...owner } = load("owner");
const shop = load("store");
const ownerKey = Keypair.fromSecret(owner.secret);
const agentKey = Keypair.fromSecret(load("agent").secret);
const agent = new ShoppingAgent(`http://127.0.0.1:${STORE_PORT}`, wallet, agentKey);
const feed = new PaymentFeed(wallet, createdLedger);

async function view() {
  const [{ balance, policy, spentToday }, payments] = await Promise.all([
    walletStatus(wallet, agentPublicKey),
    feed.update(),
  ]);
  const notes = readNotes(wallet);
  const bought = new Map(notes.map((note) => [note.transaction, note.text]));
  const active = policy !== undefined && Number(policy.expires_at) * 1000 > Date.now();
  const activity = [
    ...payments.map((payment) => ({
      at: payment.at,
      kind: "paid",
      text: bought.get(payment.transaction) ?? "Payment to the approved shop",
      amount: formatUsdc(payment.amount),
      url: txUrl(payment.transaction),
    })),
    ...notes
      .filter((note) => note.kind !== "bought")
      .map(({ at, kind, text, transaction }) => ({
        at,
        kind,
        text,
        url: transaction && txUrl(transaction),
      })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    wallet,
    balance: formatUsdc(balance),
    access: active
      ? {
          perPayment: formatUsdc(policy.max_per_payment),
          perDay: formatUsdc(policy.max_per_day),
          spentToday: formatUsdc(spentToday),
          approvedShops: policy.merchants.length,
          endsAt: new Date(Number(policy.expires_at) * 1000).toISOString(),
        }
      : null,
    activity,
    cards: CATALOG,
    attackUsd: ATTACK_USD,
  };
}

/**
 * Other websites can send requests to localhost. Checking the host stops them
 * reading this page, and checking the origin stops them pressing its buttons.
 */
const onlyThisPage: RequestHandler = (req, res, next) => {
  const { host = "", origin } = req.headers;
  const trusted = HOSTS.includes(host) && (req.method === "GET" || origin === `http://${host}`);
  if (trusted) next();
  else res.status(403).json({ error: "Open the dashboard on this computer to use it." });
};

const app = express();
app.disable("x-powered-by");
app.use(onlyThisPage, express.static(PUBLIC_DIR), express.json());

app.get("/api/state", async (_req, res) => {
  res.json(await view());
});

app.post("/api/buy", async (req, res) => {
  try {
    const { card, code, transaction } = await buyAndRecord(agent, wallet, String(req.body?.sku));
    res.json({ bought: { card, code, url: txUrl(transaction) } });
  } catch (error) {
    if (!(error instanceof WalletRefusedError)) throw error;
    res.json({ refused: { reason: error.reason } });
  }
});

app.post("/api/attack", async (_req, res) => {
  const attack = await forceTransfer(
    { wallet, to: shop.merchant, amount: usdc(ATTACK_USD) },
    agentKey,
    Keypair.fromSecret(shop.facilitatorSecret),
  );
  if (attack.status !== "FAILED") throw new Error(`Expected the network to refuse it: ${attack.hash}`);
  const reason = WALLET_ERRORS[attack.errorCode ?? 0] ?? "payment not authorized";
  record({
    wallet,
    kind: "blocked",
    text: `Forced $${ATTACK_USD} payment: ${reason}`,
    transaction: attack.hash,
  });
  res.json({ reason, url: txUrl(attack.hash) });
});

app.post("/api/access", async (req, res) => {
  if (req.body?.allowed === true) {
    await grantAgent(wallet, ownerKey, agentPublicKey, shop.merchant);
  } else {
    await revokeAgent(wallet, ownerKey, agentPublicKey);
  }
  res.json({});
});

const onError: ErrorRequestHandler = (error, req, res, _next) => {
  console.error(error);
  const message =
    req.method === "GET"
      ? "Could not read the wallet from Stellar."
      : "Something went wrong. Check the activity list before you try again.";
  res.status(500).json({ error: message });
};
app.use(onError);

await startStore(shop);
app
  .listen(DASHBOARD_PORT, "127.0.0.1", () => {
    console.log(`Dashboard: http://localhost:${DASHBOARD_PORT}`);
  })
  .once("error", (error) => {
    throw error;
  });
