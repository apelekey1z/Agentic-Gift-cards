import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { ShoppingAgent } from "./agent.js";
import { forceTransfer } from "./attack.js";
import { usdcBalance } from "./chain.js";
import { formatUsdc, txUrl, usdc } from "./config.js";
import { startStore } from "./store.js";
import { revokeAgent, setUp } from "./wallet.js";
import { WALLET_ERRORS, WalletRefusedError } from "./walletErrors.js";

/** Runs the whole story on testnet. Every step checks its result and fails loudly. */

const step = (title: string) => console.log(`\n${title}`);
const log = (line: string) => console.log(`   ${line}`);

async function expectRefusal(buy: Promise<unknown>, code: number): Promise<void> {
  try {
    await buy;
  } catch (error) {
    if (error instanceof WalletRefusedError && error.code === code) return log(error.message);
    throw error;
  }
  throw new Error(`Expected the wallet to refuse with error #${code}, but the purchase went through`);
}

step("1. The owner creates a wallet and gives an AI agent limited access");
// Nothing is saved: the demo leaves the wallet from `npm run setup` alone.
const { owner, agent: agentRole, store: shop } = await setUp(log);
const { wallet, secret } = agentRole;
const agentKey = Keypair.fromSecret(secret);
const store = await startStore(shop, 0); // any free port
const storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
const agent = new ShoppingAgent(storeUrl, wallet, agentKey);

try {
  step("2. The agent buys a $10 card, paying over x402");
  const purchase = await agent.buy("psn-10");
  log(`${purchase.card}: ${purchase.code}`);
  log(`Paid: ${txUrl(purchase.transaction)}`);

  step("3. The agent tries a $50 card, over its $25 limit");
  await expectRefusal(agent.buy("psn-50"), 4);

  step("4. A hijacked agent skips every check and sends $50 straight to the network");
  const before = await usdcBalance(wallet);
  const attack = await forceTransfer(
    { wallet, to: shop.merchant, amount: usdc(50) },
    agentKey,
    Keypair.fromSecret(shop.facilitatorSecret),
  );
  const after = await usdcBalance(wallet);
  if (attack.status !== "FAILED" || attack.errorCode !== 4 || after !== before) {
    throw new Error(`The attack was not stopped as expected: ${attack.status}, ${attack.hash}`);
  }
  log(`Failed on-chain: ${WALLET_ERRORS[attack.errorCode]} (contract error #${attack.errorCode})`);
  log(txUrl(attack.hash));
  log(`Wallet balance unchanged: $${formatUsdc(after)}`);

  step("5. The owner removes the agent's access");
  log(txUrl(await revokeAgent(wallet, Keypair.fromSecret(owner.secret), owner.agentPublicKey)));
  await expectRefusal(agent.buy("psn-10"), 1);

  console.log("\nAll five steps behaved as expected. Try it yourself with `npm run dashboard`.");
} finally {
  store.close();
}
