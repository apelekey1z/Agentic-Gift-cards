import { saveAll } from "./state.js";
import { setUp } from "./wallet.js";

saveAll(await setUp(console.log));
