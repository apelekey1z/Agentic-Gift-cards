import { fileURLToPath } from "node:url";
import { Asset, Networks, StrKey } from "@stellar/stellar-sdk";
import { USDC_TESTNET_ADDRESS } from "@x402/stellar";
import { retryConnections } from "./network.js";

/** Testnet only. Nothing in this project reads a mainnet key or URL. */
export const NETWORK = "stellar:testnet" as const;
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
retryConnections([RPC_URL, FRIENDBOT_URL]);

export const USDC_CONTRACT = USDC_TESTNET_ADDRESS;
export const USDC_ASSET = new Asset(
  "USDC",
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);
const UNITS_PER_USDC = 10_000_000n;

export const STORE_PORT = Number(process.env.PORT ?? 4021);
export const STORE_URL = process.env.STORE_URL ?? `http://localhost:${STORE_PORT}`;

export const DASHBOARD_PORT = Number(process.env.DASHBOARD_PORT ?? 4022);

export const WASM_PATH = fileURLToPath(
  new URL("../wasm/agent_wallet.wasm", import.meta.url),
);
export const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));
export const STATE_DIR = fileURLToPath(new URL("../.state", import.meta.url));

/** The all-zero account: a stand-in source for simulations, which are never signed or sent. */
export const READ_ONLY_ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

export const usdc = (whole: number): bigint => BigInt(Math.round(whole * 100)) * (UNITS_PER_USDC / 100n);
export const formatUsdc = (units: bigint): string => (Number(units) / Number(UNITS_PER_USDC)).toFixed(2);
export const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const rawPublicKey = (g: string): Buffer => Buffer.from(StrKey.decodeEd25519PublicKey(g));
