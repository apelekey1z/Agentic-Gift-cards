import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { CATALOG, demoCode } from "../src/catalog.js";
import { formatUsdc, usdc, USDC_CONTRACT } from "../src/config.js";
import { canRepeat, retryConnections } from "../src/network.js";
import { startStore } from "../src/store.js";
import { WalletRefusedError } from "../src/walletErrors.js";

test("USDC amounts convert exactly", () => {
  assert.equal(usdc(10), 100_000_000n);
  assert.equal(usdc(0.29), 2_900_000n);
  assert.equal(formatUsdc(usdc(25)), "25.00");
});

test("demo codes cannot be mistaken for real ones", () => {
  for (const card of CATALOG) assert.match(demoCode(card), /^DEMO-.+-NOT-REAL$/);
});

test("refusals explain themselves", () => {
  assert.match(new WalletRefusedError(4).message, /over the limit for one payment/);
});

test("the store lists cards for free and asks for payment before giving a code", async () => {
  const merchant = Keypair.random().publicKey();
  const store = await startStore({ merchant, facilitatorSecret: Keypair.random().secret() }, 0);
  const url = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  try {
    const catalog = (await (await fetch(`${url}/catalog`)).json()) as { cards: unknown[] };
    assert.equal(catalog.cards.length, CATALOG.length);

    const unpaid = await fetch(`${url}/buy/psn-10`, { method: "POST" });
    assert.equal(unpaid.status, 402);
    assert.doesNotMatch(await unpaid.text(), /DEMO-/);
    const [terms] = decodePaymentRequiredHeader(unpaid.headers.get("PAYMENT-REQUIRED") ?? "").accepts;
    assert.equal(terms?.payTo, merchant);
    assert.equal(terms?.amount, usdc(10).toString());
    assert.equal(terms?.asset, USDC_CONTRACT);

    assert.equal((await fetch(`${url}/buy/nope`, { method: "POST" })).status, 404);
  } finally {
    store.close();
  }
});

const dropped = (code: string) => new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
const call = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method });

test("a transaction is only sent again if it never left", () => {
  assert.equal(canRepeat(dropped("ECONNRESET"), call("simulateTransaction")), true);
  assert.equal(canRepeat(dropped("ECONNRESET"), call("sendTransaction")), false);
  assert.equal(canRepeat(dropped("ECONNREFUSED"), call("sendTransaction")), true);
  assert.equal(canRepeat(new Error("bug"), call("simulateTransaction")), false);
});

test("short connection drops are retried, for the listed servers only", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw dropped("ECONNRESET");
    return new Response("ok");
  };
  try {
    retryConnections(["https://rpc.test"]);
    const init = { method: "POST", body: call("getHealth") };
    assert.equal(await (await fetch("https://rpc.test/", init)).text(), "ok");
    assert.equal(calls, 2);
    calls = 0;
    await assert.rejects(fetch("https://other.test/", init));
  } finally {
    globalThis.fetch = original;
  }
});
