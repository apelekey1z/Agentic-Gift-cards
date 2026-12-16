import { authorizeEntry, nativeToScVal, xdr, type Keypair } from "@stellar/stellar-sdk";
import type { ClientStellarSigner } from "@x402/stellar";

type AuthorizeEntry = typeof authorizeEntry;

/**
 * Signs for the agent-wallet contract with one of its keys.
 *
 * The SDK's default signer expects the key to match the account address. Here
 * the account is a contract (C...) and the key is its owner or an agent, so we
 * build the `Vec<Signature>` value that the contract's `__check_auth` expects.
 */
export function authorizeWith(key: Keypair): AuthorizeEntry {
  return (entry, _signer, validUntilLedger, networkPassphrase) =>
    authorizeEntry(
      entry,
      async (_preimage, payload) => ({
        signatureScVal: xdr.ScVal.scvVec([
          nativeToScVal(
            { public_key: key.rawPublicKey(), signature: key.sign(payload) },
            { type: { public_key: ["symbol", null], signature: ["symbol", null] } },
          ),
        ]),
      }),
      validUntilLedger,
      networkPassphrase,
    );
}

/** An x402 client signer that pays from the wallet contract. */
export function walletSigner(wallet: string, key: Keypair): ClientStellarSigner {
  return {
    address: wallet,
    authorizeEntry: authorizeWith(key),
    signAuthEntry: async () => {
      throw new Error("Contract wallets sign through authorizeEntry");
    },
  };
}
