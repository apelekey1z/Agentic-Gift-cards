import { STORE_PORT } from "./config.js";
import { load } from "./state.js";
import { startStore } from "./store.js";

await startStore(load("store"));
console.log(`Gift card store (demo codes, testnet) on http://localhost:${STORE_PORT}/catalog`);
