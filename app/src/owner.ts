import { Keypair } from "@stellar/stellar-sdk";
import { txUrl } from "./config.js";
import { load } from "./state.js";
import { describeWallet, revokeAgent } from "./wallet.js";

const { wallet, secret, agentPublicKey } = load("owner");
const command = process.argv[2];

if (command === "revoke") {
  const hash = await revokeAgent(wallet, Keypair.fromSecret(secret), agentPublicKey);
  console.log(`Agent access removed: ${txUrl(hash)}`);
} else if (command === "status") {
  console.log(await describeWallet(wallet, agentPublicKey));
} else {
  console.error("Usage: npm run wallet -- <status|revoke>");
  process.exitCode = 1;
}
