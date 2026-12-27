import { Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';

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
const BACKED_UP_KEY = 'arbiter_local_wallet_backed_up'; // the address that was backed up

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

export const isAddress = (text) => StrKey.isValidEd25519PublicKey(text);

/** Address of the wallet left in this browser, or null. */
export const savedAddress = () => loadLocalWallet()?.address ?? null;

/**
 * Puts an existing secret key into this browser. Throws code WOULD_REPLACE if
 * a different key is already here and `replace` isn't set: overwriting it
 * destroys that wallet unless it was backed up. Error text never includes
 * what the user typed.
 */
export function importLocalWallet(input, { replace = false } = {}) {
  const secret = String(input || '').trim();
  if (StrKey.isValidEd25519PublicKey(secret)) {
    throw new Error('that is a public address (it starts with G). The secret key starts with S.');
  }
  if (!StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error('that is not a valid secret key. It starts with S and has 56 characters.');
  }
  const current = localStorage.getItem(STORAGE_KEY);
  if (current && current !== secret && !replace) {
    let address = 'a damaged key';
    try {
      address = savedAddress();
    } catch {
      // unreadable, but still the user's to give up
    }
    const err = new Error(`This browser already holds a different wallet (${address}). Replacing it deletes that key for good unless you backed it up.`);
    err.code = 'WOULD_REPLACE';
    throw err;
  }
  localStorage.setItem(STORAGE_KEY, secret);
  const wallet = walletFrom(Keypair.fromSecret(secret));
  localStorage.setItem(BACKED_UP_KEY, wallet.address); // they just typed it in, so they have it
  return wallet;
}

export function removeLocalWallet() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(BACKED_UP_KEY);
}

export function markBackedUp() {
  localStorage.setItem(BACKED_UP_KEY, savedAddress());
}

export function isBackedUp() {
  const address = savedAddress();
  return Boolean(address) && localStorage.getItem(BACKED_UP_KEY) === address;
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
