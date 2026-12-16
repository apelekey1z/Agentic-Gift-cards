# Agentic Gift Cards

**Let an AI agent buy gift cards for you, with spending limits it cannot break.**

An AI agent that can pay is useful. An AI agent that holds your wallet key is a
risk: one bad prompt or one leaked key and the money is gone. Agentic Gift Cards puts
the limits in the wallet itself. The wallet is a Stellar smart contract, and
the network refuses any payment that breaks the owner's rules, whatever the
agent's software does.

- The **owner** sets, per agent: one token, a limit per payment, a limit per
  day, a list of approved shops and an end date. Access can be removed at once.
- The **agent** shops through an MCP tool and pays with
  [x402](https://www.x402.org/) (HTTP 402) in USDC. It holds only its own
  limited key and needs no XLM.
- The **shop** gives out a code only after the payment has settled on Stellar.

Everything runs on **testnet**, and the gift card codes are **fake**.

Built by [ApkXchange](https://www.apkxchange.com), where people in Ghana buy and
sell gift cards.

## How to run

You need **Node.js 22.12 or newer** and internet access. There are no accounts,
API keys or environment variables to set up: the demo creates and funds its own
testnet accounts.

```sh
cd app
npm ci
npm run demo
```

It takes one to two minutes and prints a link for every transaction:

1. The owner deploys a wallet and gives an agent $25 per payment, $40 per day.
2. The agent buys a $10 card over x402.
3. The agent tries a $50 card. The wallet refuses.
4. A "hijacked" agent skips every check and sends $50 straight to the network.
   The transaction **fails on-chain** and the balance does not change.
5. The owner removes the agent. Its next purchase is refused.

The command stops with an error if any step does not behave this way.

### Try it on a page

```sh
npm run dashboard
```

Open <http://localhost:4022>. The first run creates a testnet wallet, which
takes about a minute. The page shows the owner's balance, limits and activity,
and has buttons that play the agent: buy a card, go over the limit, or force a
payment past every check. The owner can remove access and give it back.

### Shop with your own AI agent

Leave the dashboard running, so the store is open and purchases appear on the
page. (`npm run setup` and `npm run store` do the same without a page.) Then add
this MCP server to your AI app's settings, with the full path to the `app`
folder:

```json
{
  "mcpServers": {
    "agentic-gift-cards": {
      "command": "npm",
      "args": ["--prefix", "/full/path/to/app", "run", "--silent", "mcp"]
    }
  }
}
```

Ask it to *"buy me a $10 PlayStation card"*, then *"now get the $50 one"*. The
tools are `list_cards`, `wallet_status` and `buy_card`.

As the owner, check the wallet or cut the agent off at any time:

```sh
npm run wallet -- status
npm run wallet -- revoke
```

### Optional settings

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4021` | Port for the store |
| `DASHBOARD_PORT` | `4022` | Port for the dashboard |
| `STORE_URL` | `http://localhost:$PORT` | Store the agent buys from |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Testnet RPC server |

## Proof on testnet

From one run of `npm run demo` (testnet is reset from time to time, so run it
again if these links stop working):

| What | Link |
|---|---|
| Wallet contract | [`CAWAN5NY…YCZ4J`](https://stellar.expert/explorer/testnet/contract/CAWAN5NYPRKTV7R64VLOVYJMXYWHYLUENNUCIQCMQ2DGTOZWZZHYCZ4J) |
| Agent's limits set by the owner | [`40effc04…`](https://stellar.expert/explorer/testnet/tx/40effc0452d3c42ac25e80673e0b7588441582031a5a0b3caf18a48fbbf0cbbc) |
| $10 card paid over x402 | [`56523100…`](https://stellar.expert/explorer/testnet/tx/5652310087073af1b91663192274e61f218338d575011259645c565d99b92787) |
| Forced $50 payment, failed | [`af463371…`](https://stellar.expert/explorer/testnet/tx/af463371cd978ee5bd8800fe33fefb44421952963b6259b4a45528c47466ca26) |
| Agent's access removed | [`eb7a5670…`](https://stellar.expert/explorer/testnet/tx/eb7a567064a9d9a6873db626cb93b69433399a106064b82c7f98dee9816734ae) |

## How it works

```
AI app ──MCP──> agent (agent key) ──HTTP + x402──> store ──> Stellar testnet
                                                              │
                                             USDC.transfer(wallet → shop)
                                                              │
                                              wallet.__check_auth: allowed?
```

1. The agent asks to buy. The store answers `402 Payment Required` with a price.
2. The agent signs one USDC transfer from the wallet with its own key.
3. The store's x402 facilitator submits it and pays the network fee.
4. USDC asks the wallet contract to approve. `__check_auth` checks the
   signature, token, shop, amount, daily total and end date, or refuses.
5. The store returns the code once the payment has settled.

| Path | What it is |
|---|---|
| `contracts/agent-wallet/src/lib.rs` | The wallet contract |
| `app/src/walletSigner.ts` | Lets x402 pay from a contract wallet |
| `app/src/agent.ts`, `mcp.ts` | The shopping agent and its MCP tools |
| `app/src/store.ts` | The shop, with its own x402 facilitator |
| `app/src/dashboard.ts`, `app/public/` | The owner's page (asset credits in `app/public/assets/NOTICE.md`) |
| `app/src/activity.ts` | Payment history from the ledger, plus noted refusals |
| `app/src/attack.ts` | The forced payment in step 4 |
| `app/wasm/agent_wallet.wasm` | The built contract, so the demo needs no Rust |

Two things we learned that may help others building on x402 with contract
wallets:

- The facilitator accepts only the token transfer event, so a wallet that
  publishes its own event in `__check_auth` has its payments rejected.
- x402 reports a refusal only as an authorization error. We simulate the
  signed transfer again and read the wallet's own error code from the
  diagnostic events, so the agent can tell its user why.

## Tests

```sh
cd app && npm test      # types, store and conversions, no network needed
cargo test              # 12 contract tests, needs Rust
```

To rebuild the contract, install Rust 1.84 or newer, the `wasm32v1-none` target
and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli), then run
`npm run build:contract` in `app`.

## What is mocked or unfinished

- **Gift cards are fake.** Codes look like `DEMO-PSN-10-…-NOT-REAL`. There is no
  real supplier or stock behind the shop.
- **Testnet only.** The contract has not been audited. Do not use it with real
  money.
- **No order recovery.** If the connection drops after the payment settles, the
  agent does not get the code. A real shop needs an order lookup.
- **Refusals are self-reported.** The dashboard reads payments from the ledger,
  but a refused purchase never gets there, so the agent's side notes it in a
  local file. The ledger events go back about a week.
- **The dashboard holds every key,** so one page can play both sides. It answers
  only on your own computer.
- **Keys are plain files** in `app/.state` (git-ignored, readable only by you).
  Owner, agent and shop keys are separate, but on one computer an agent with
  file access could read the owner's. Keep the owner key elsewhere for real use.
- **Limits are per agent key.** There is no limit across all agents together,
  and the day changes at midnight UTC.

## License

[MIT](LICENSE). Fonts, icons and the ApkXchange logo have their own terms, listed
in [NOTICE.md](app/public/assets/NOTICE.md).
