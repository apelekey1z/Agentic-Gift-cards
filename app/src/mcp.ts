import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair } from "@stellar/stellar-sdk";
import { z } from "zod";
import { buyAndRecord } from "./activity.js";
import { ShoppingAgent } from "./agent.js";
import { STORE_URL, txUrl } from "./config.js";
import { load } from "./state.js";
import { describeWallet } from "./wallet.js";

// This process holds only the agent key. Stdout belongs to the MCP protocol.
const { wallet, secret } = load("agent");
const key = Keypair.fromSecret(secret);
const agent = new ShoppingAgent(STORE_URL, wallet, key);

const reply = async (work: () => Promise<string>) => {
  try {
    return { content: [{ type: "text" as const, text: await work() }] };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text" as const, text }] };
  }
};

const mcp = new McpServer({ name: "agentic-gift-cards", version: "0.1.0" });

mcp.registerTool(
  "list_cards",
  { description: "List the gift cards on sale, with prices in USDC.", annotations: { readOnlyHint: true } },
  () =>
    reply(async () =>
      (await agent.catalog()).map((c) => `${c.sku}: ${c.name}, $${c.priceUsd}`).join("\n"),
    ),
);

mcp.registerTool(
  "wallet_status",
  {
    description: "Show the wallet balance, your spending limits and what you have spent today.",
    annotations: { readOnlyHint: true },
  },
  () => reply(() => describeWallet(wallet, key.publicKey())),
);

mcp.registerTool(
  "buy_card",
  {
    description:
      "Buy one gift card. Spends testnet USDC from the owner's wallet. " +
      "The wallet contract refuses anything over the owner's limits; do not retry a refused purchase.",
    inputSchema: { sku: z.string().describe("The sku from list_cards, e.g. psn-10") },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  ({ sku }) =>
    reply(async () => {
      const { card, code, orderId, transaction } = await buyAndRecord(agent, wallet, sku);
      return `Bought ${card}\nCode: ${code}\nOrder: ${orderId}\nPayment: ${txUrl(transaction)}`;
    }),
);

await mcp.connect(new StdioServerTransport());
