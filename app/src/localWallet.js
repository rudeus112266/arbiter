import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * A locally-generated, browser-held keypair as an alternative to installing
 * a wallet extension. This is deliberately NOT a first-party
 * custodial/embedded wallet (which would introduce real custody and
 * regulatory surface); the secret lives only in this browser's localStorage
 * and is never sent anywhere, so the trust model is the same as a browser
 * extension wallet, just without hardware backing. That's a real, disclosed
 * tradeoff: anyone who can run JS in this origin (e.g. via an XSS bug) could
 * read it. Fine for a quick-start/demo identity; a production deployment
 * should offer this alongside, not instead of, real wallets.
 */
const STORAGE_KEY = 'arbiter_local_wallet_secret';

/** Returns the raw secret for a "back this up somewhere safe" reveal: there
 * is no recovery path if localStorage is cleared (browser reset, private
 * browsing, different device). Never logged, never sent to the backend. */
export function getLocalWalletSecret() {
  return localStorage.getItem(STORAGE_KEY);
}

/** The wallet already in this browser, or null. Never creates one. */
export function loadLocalWallet() {
  const secret = localStorage.getItem(STORAGE_KEY);
  if (!secret) return null;
  try {
    return walletFrom(Keypair.fromSecret(secret));
  } catch {
    // Never fall through to creating a new key over whatever is there.
    throw new Error('the wallet key saved in this browser is damaged. Restore it from your backup.');
  }
}

export function createOrLoadLocalWallet() {
  const existing = loadLocalWallet();
  if (existing) return existing;
  const keypair = Keypair.random();
  localStorage.setItem(STORAGE_KEY, keypair.secret());
  return walletFrom(keypair);
}

/** Same signTransaction shape as StellarWalletsKit, so the rest of the app
 * doesn't need to know which wallet is active. */
function walletFrom(keypair) {
  return {
    address: keypair.publicKey(),
    async signTransaction(xdr, { networkPassphrase }) {
      const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
      tx.sign(keypair);
      return { signedTxXdr: tx.toXDR() };
    },
  };
}
