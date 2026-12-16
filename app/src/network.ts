import { setTimeout } from "node:timers/promises";

const ATTEMPTS = 4;

/** Failures that happen before anything is sent, so repeating the request is always safe. */
const NEVER_SENT = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** May this failed request be repeated without the risk of doing something twice? */
export function canRepeat(error: unknown, body: unknown): boolean {
  const cause = error instanceof TypeError ? (error.cause as { code?: string } | undefined) : undefined;
  if (!cause) return false; // not a connection problem
  if (cause.code && NEVER_SENT.has(cause.code)) return true;
  // The connection broke midway. Reading again is harmless; sending again may not be.
  return typeof body === "string" && body.includes('"jsonrpc"') && !body.includes('"sendTransaction"');
}

/**
 * Makes `fetch` ride out short connection drops to the given servers.
 *
 * Three libraries here call the Stellar RPC server on their own, and one lost
 * connection would otherwise fail a whole purchase. Wrapping `fetch` covers all
 * of them. Other addresses, such as the store, are left alone.
 */
export function retryConnections(urls: string[]): void {
  const origins = new Set(urls.map((url) => new URL(url).origin));
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!origins.has(new URL(url).origin)) return send(input, init);
    for (let attempt = 1; ; attempt++) {
      try {
        return await send(input, init);
      } catch (error) {
        if (attempt === ATTEMPTS || !canRepeat(error, init?.body)) throw error;
        await setTimeout(500 * attempt);
      }
    }
  };
}
