import { errorFromResponse } from './errors.js';

/**
 * Login for every page: which wallet is active, and the bearer token that
 * proves control of its address. No DOM and no static wallet/SDK imports
 * here, so it runs in node tests and pages load without the wallet code.
 *
 * Persistence:
 *  - localStorage `arbiter_last_wallet`: {type, walletId?, address}. Not secret.
 *  - sessionStorage `arbiter_session`: {address, token, expiresAt}. Scoped to
 *    the tab, so it survives a refresh and page changes but not closing it.
 * The backend's token only says "controls this address", so one token serves
 * both the worker (/workers/*) and buyer (/payers/*) routes.
 */
export const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
const LAST_WALLET_KEY = 'arbiter_last_wallet';
const SESSION_KEY = 'arbiter_session';
const EXPIRY_MARGIN_MS = 60_000;
const WALLET_TIMEOUT_MS = 120_000;

export function createSession({
  backendUrl = '',
  networkPassphrase = NETWORK_PASSPHRASE,
  fetchFn = (...args) => fetch(...args),
  local = safeStorage(() => localStorage),
  tab = safeStorage(() => sessionStorage),
  loadKit = () => import('./walletKit.js').then((m) => m.getKit()),
  loadLocalWallet = () => import('./localWallet.js'),
  now = Date.now,
  walletTimeoutMs = WALLET_TIMEOUT_MS,
  onStatus = () => {},
} = {}) {
  let current = null; // { type: 'local' | 'extension', address, walletId, getWallet }
  let pendingAuth = null; // shared by concurrent ensureSession() calls

  const info = () => (current ? { address: current.address, type: current.type } : null);

  function activate(next) {
    pendingAuth = null; // a login started for the previous wallet is void
    current = next;
    writeJson(local, LAST_WALLET_KEY, { type: next.type, walletId: next.walletId, address: next.address });
    return info();
  }

  /** Opens the wallet picker. Resolves null if the user closes it. */
  async function connectExtension() {
    const kit = await loadKit();
    const option = await new Promise((resolve, reject) => {
      kit.openModal({ onWalletSelected: resolve, onClosed: () => resolve(null) }).catch(reject);
    });
    if (!option) return null;
    kit.setWallet(option.id);
    onStatus('Waiting for your wallet. Look for its pop-up…');
    const { address } = await withTimeout(kit.getAddress(), walletTimeoutMs);
    return activate({ type: 'extension', address, walletId: option.id, getWallet: async () => kit });
  }

  function activateLocal(wallet) {
    return activate({ type: 'local', address: wallet.address, getWallet: async () => wallet });
  }

  /** Loads this browser's quick-start wallet, creating it on first use. */
  async function quickStart() {
    const { createOrLoadLocalWallet } = await loadLocalWallet();
    return activateLocal(createOrLoadLocalWallet());
  }

  /** Page load: log back in without a click and without a wallet pop-up.
   * Resolves null when there is nothing to restore. */
  async function restore() {
    const last = readJson(local, LAST_WALLET_KEY);
    if (last?.type === 'local') {
      const wallet = (await loadLocalWallet()).loadLocalWallet(); // never creates one
      if (wallet) return activateLocal(wallet);
    } else if (last?.type === 'extension' && last.walletId && last.address) {
      const { walletId, address } = last;
      return activate({
        type: 'extension',
        address,
        walletId,
        getWallet: async () => {
          const kit = await loadKit();
          kit.setWallet(walletId);
          return kit;
        },
      });
    }
    local.removeItem(LAST_WALLET_KEY);
    return null;
  }

  /** Same shape as a wallet's own signTransaction: resolves {signedTxXdr}. */
  async function signTransaction(xdr) {
    if (!current) throw new Error('log in first');
    const { address, getWallet, type } = current;
    const wallet = await getWallet();
    if (type === 'extension') onStatus('Waiting for your wallet. Look for its pop-up…');
    const { signedTxXdr, signerAddress } = await withTimeout(wallet.signTransaction(xdr, { address, networkPassphrase }), walletTimeoutMs);
    if (signerAddress && signerAddress !== address) {
      throw new Error('your wallet is now using a different account. Switch it back, or log out and connect again.');
    }
    return { signedTxXdr };
  }

  function storedToken() {
    const saved = readJson(tab, SESSION_KEY);
    if (!saved?.token || saved.address !== current?.address) return null;
    return now() < saved.expiresAt - EXPIRY_MARGIN_MS ? saved.token : null;
  }

  /**
   * Resolves a bearer token for the active address, signing a challenge if
   * there isn't a live one. With {silent: true} it resolves null instead of
   * opening an extension wallet's pop-up; a quick-start wallet signs without
   * asking, so silent makes no difference there.
   */
  async function ensureSession({ silent = false } = {}) {
    if (!current) throw new Error('log in first');
    const token = storedToken();
    if (token) return token;
    if (silent && current.type !== 'local') return null;
    if (!pendingAuth) {
      const mine = authenticate(current).finally(() => {
        if (pendingAuth === mine) pendingAuth = null;
      });
      pendingAuth = mine;
    }
    return pendingAuth;
  }

  async function authenticate(who) {
    try {
      return await proveControl(who);
    } catch (err) {
      // The server keeps one challenge per address, so a second tab logging
      // in at the same moment invalidates ours. A quick-start wallet can
      // simply try again; an extension user shouldn't get a second pop-up.
      if (err.status !== 401 || who.type !== 'local') throw err;
      return proveControl(who);
    }
  }

  async function proveControl(who) {
    const base = `${backendUrl}/workers/${who.address}/session`;
    const challengeRes = await fetchFn(`${base}/challenge`, { method: 'POST' });
    if (!challengeRes.ok) throw await errorFromResponse(challengeRes, 'could not start login');
    const { xdr } = await challengeRes.json();
    if (current !== who) throw new Error('you logged out before login finished');
    const { signedTxXdr } = await signTransaction(xdr);
    const res = await fetchFn(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signedXdr: signedTxXdr }),
    });
    if (!res.ok) throw await errorFromResponse(res, 'could not finish login');
    const { token, expiresAt } = await res.json();
    // Logging out (or switching wallet) mid-login must not leave a token behind.
    if (current !== who) throw new Error('you logged out before login finished');
    writeJson(tab, SESSION_KEY, { address: who.address, token, expiresAt });
    return token;
  }

  /** Forgets `rejected` unless a newer token has already replaced it. */
  function dropToken(rejected) {
    if (!rejected || readJson(tab, SESSION_KEY)?.token === rejected) tab.removeItem(SESSION_KEY);
  }

  /**
   * Runs send(token) -> Response. On a 401 it drops the token, logs in again
   * once and resends once; a second 401 is returned to the caller. With
   * {silent: true} it resolves null instead of opening a wallet pop-up.
   */
  async function withSession(send, { silent = false } = {}) {
    const token = await ensureSession({ silent });
    if (!token) return null;
    const res = await send(token);
    if (res.status !== 401) return res;
    dropToken(token);
    const fresh = await ensureSession({ silent });
    if (!fresh) return null;
    return send(fresh);
  }

  /** Ends the login. A quick-start key stays on this device. */
  function logout() {
    current = null;
    pendingAuth = null;
    tab.removeItem(SESSION_KEY);
    local.removeItem(LAST_WALLET_KEY);
  }

  return {
    connectExtension,
    quickStart,
    restore,
    ensureSession,
    withSession,
    dropToken,
    signTransaction,
    logout,
    getAddress: () => current?.address ?? null,
    getWalletType: () => current?.type ?? null,
  };
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('your wallet did not respond. Open it, then try again.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key));
  } catch {
    return null; // corrupted entry: same as nothing saved
  }
}

function writeJson(storage, key, value) {
  storage.setItem(key, JSON.stringify(value));
}

/** Browsers that block storage throw on access. Login then still works for
 * as long as the page stays open; it just isn't remembered. */
export function safeStorage(getStorage) {
  const memory = new Map();
  const attempt = (fn, fallback) => {
    try {
      return fn(getStorage());
    } catch {
      return fallback();
    }
  };
  return {
    getItem: (k) => attempt((s) => s.getItem(k), () => null) ?? memory.get(k) ?? null,
    setItem: (k, v) => attempt((s) => s.setItem(k, v), () => memory.set(k, v)),
    removeItem: (k) => {
      memory.delete(k);
      attempt((s) => s.removeItem(k), () => {});
    },
  };
}
