import { $, show, setStatus, withBusy, sentence, copyText, shortAddress } from './ui.js';
import { messageOf } from './errors.js';
import { createSession, safeStorage } from './session.js';
import { createAccount, usdcAsset, formatUsdc } from './account.js';
import { serverConfig } from './serverConfig.js';

/**
 * The login and wallet panels (partials/wallet.html), shared by the console
 * and the dashboard. `onLogin({silent})` runs after every login, `onLogout()`
 * after every logout; silent means the page restored it by itself, so nothing
 * may open a wallet pop-up. `onAccount({ready, balance, canClaim})` runs whenever the
 * on-chain account was (re)read; `onServer(state)` when the backend was checked.
 */
export function initWalletUi({ backendUrl, onLogin, onLogout, onAccount = () => {}, onServer = () => {}, log }) {
  const el = {
    connect: $('panel-connect'), lead: $('connect-lead'), quickStart: $('btn-quick-start'), connectBtn: $('btn-connect'), connectStatus: $('connect-status'),
    restoreBox: $('restore-box'), restoreForm: $('restore-form'), restoreSecret: $('restore-secret'), restoreConfirm: $('restore-confirm'),
    restoreConfirmText: $('restore-confirm-text'), restoreBtn: $('btn-restore'), restoreCancel: $('btn-restore-cancel'), restoreStatus: $('restore-status'),
    wallet: $('panel-wallet'), kind: $('wallet-kind'), address: $('wallet-address'), copyAddress: $('btn-copy-address'), logout: $('btn-logout'), status: $('wallet-status'),
    notice: $('service-notice'), noticeText: $('service-text'), noticeRetry: $('btn-service-retry'),
    balance: $('wallet-balance'), faucet: $('btn-faucet'), checkAccount: $('btn-check-account'), onboardPanel: $('panel-onboard'), onboard: $('btn-onboard'),
    localTools: $('local-wallet-tools'), backupBox: $('backup-box'), backupSummary: $('backup-summary'), backupSecret: $('backup-secret'), reveal: $('btn-reveal-secret'),
    copySecret: $('btn-copy-secret'), backedUp: $('btn-backed-up'), backupStatus: $('backup-status'),
    removeBox: $('remove-box'), removeConfirm: $('remove-confirm'), remove: $('btn-remove-wallet'),
  };

  const session = createSession({
    backendUrl,
    onStatus: (text) => setStatus(session.getAddress() ? el.status : el.connectStatus, text),
  });
  const localWallet = () => import('./localWallet.js');

  let config = {};
  let account = null;
  // Remembered so the button doesn't come back after a refresh. Only a hint:
  // the server decides who may claim.
  const FAUCET_KEY = 'arbiter_faucet_claimed';
  const storage = safeStorage(() => localStorage);
  const hasClaimed = (address) => (storage.getItem(FAUCET_KEY) || '').split(',').includes(address);
  const rememberClaim = (address) => { if (!hasClaimed(address)) storage.setItem(FAUCET_KEY, [storage.getItem(FAUCET_KEY), address].filter(Boolean).join(',')); };

  // --- Server state --------------------------------------------------------
  // Said up front: a login that can only fail should not be offered.

  async function connectToServer() {
    setLoginDisabled(true);
    setStatus(el.connectStatus, 'Connecting…');
    const result = await serverConfig.check();
    config = result.config;
    account = createAccount({ session, backendUrl, asset: usdcAsset(config), horizonUrl: import.meta.env.VITE_HORIZON_URL || undefined });
    setStatus(el.connectStatus, '');
    show(el.notice, result.state !== 'ok');
    show(el.noticeRetry, result.state === 'down');
    if (result.state === 'down') el.noticeText.textContent = "Arbiter's server is not answering right now, so logging in and asking questions will not work. Your wallet is safe in this browser.";
    if (result.state === 'demo') el.noticeText.textContent = 'This is a demo server: you can try the free sample question on the “Ask a question” page. Logging in and paying are switched off.';
    onServer(result.state);
    if (result.state === 'ok') await login(session.restore, { silent: true });
  }

  el.noticeRetry.addEventListener('click', () => withBusy(el.noticeRetry, 'Checking…', el.connectStatus, connectToServer));

  // --- On-chain account ----------------------------------------------------

  /** Re-reads the balance. A failed read never looks like an empty wallet. */
  async function refreshAccount() {
    const address = session.getAddress();
    if (!address) return;
    try {
      const state = await account.load(address);
      if (session.getAddress() !== address) return; // logged out meanwhile
      el.balance.textContent = `${formatUsdc(state.balance)} test USDC`;
      show(el.checkAccount, false);
      show(el.onboardPanel, !state.ready);
      const canClaim = state.ready && Boolean(config.faucet?.enabled) && !hasClaimed(address);
      show(el.faucet, canClaim);
      if (config.faucet?.amount) el.faucet.textContent = `Get ${Number(config.faucet.amount)} test USDC`;
      onAccount({ ...state, canClaim });
    } catch (err) {
      if (session.getAddress() !== address) return;
      setStatus(el.status, sentence(`could not read your wallet balance: ${messageOf(err)}`), 'error');
      show(el.checkAccount, true);
    }
  }

  el.checkAccount.addEventListener('click', () => withBusy(el.checkAccount, 'Checking…', el.status, async () => {
    setStatus(el.status, '');
    await refreshAccount();
  }));

  el.onboard.addEventListener('click', () => withBusy(el.onboard, 'Setting up…', el.status, async () => {
    await account.setUp({ onProgress: (text) => setStatus(el.status, text) });
    log('Wallet set up on the Stellar test network.');
    setStatus(el.status, 'Your wallet is ready.', 'ok');
    await refreshAccount();
  }));

  el.faucet.addEventListener('click', () => withBusy(el.faucet, 'Sending…', el.status, async () => {
    const address = session.getAddress();
    setStatus(el.status, 'Sending test USDC to your wallet…');
    const { balance } = await account.load(address);
    const { amount, pending, alreadyClaimed } = await account.claimTestUsdc();
    rememberClaim(address);
    if (alreadyClaimed) setStatus(el.status, 'This wallet has already had its free test USDC.');
    else if (pending) {
      setStatus(el.status, `${formatUsdc(amount)} test USDC is on its way. This can take up to a minute…`);
      const arrived = await account.waitForFunds(address, balance);
      if (session.getAddress() !== address) return; // logged out while waiting
      if (arrived) setStatus(el.status, `${formatUsdc(amount)} test USDC added to your wallet.`, 'ok');
      else {
        setStatus(el.status, 'Your test USDC has not arrived yet. Press “Check again” in a minute.');
        await refreshAccount();
        show(el.checkAccount, true);
        return;
      }
    } else setStatus(el.status, `${formatUsdc(amount)} test USDC added to your wallet.`, 'ok');
    log(el.status.textContent);
    await refreshAccount();
  }));

  // --- Login -------------------------------------------------------------

  function setLoginDisabled(disabled) {
    for (const b of [el.quickStart, el.connectBtn, el.restoreBtn]) b.disabled = disabled;
  }

  /** One login at a time: every way in is disabled while one is running. */
  async function login(start, { status = el.connectStatus, silent = false } = {}) {
    setLoginDisabled(true);
    try {
      if (!(await start())) {
        setStatus(status, '');
        return showLoggedOut();
      }
      setStatus(status, '');
      await showLoggedIn();
      await Promise.all([refreshAccount(), onLogin({ silent })]);
    } catch (err) {
      setStatus(session.getAddress() ? el.status : status, sentence(messageOf(err)), 'error');
      log(`Login failed: ${messageOf(err)}`);
    } finally {
      setLoginDisabled(false);
    }
  }

  el.quickStart.addEventListener('click', () => login(session.quickStart));
  el.connectBtn.addEventListener('click', () => {
    setStatus(el.connectStatus, 'Opening the wallet list…');
    login(session.connectExtension);
  });

  async function showLoggedIn() {
    const address = session.getAddress();
    const isLocal = session.getWalletType() === 'local';
    el.address.textContent = shortAddress(address);
    el.address.title = address;
    el.kind.textContent = isLocal ? 'Logged in with the wallet in this browser' : 'Logged in with your connected wallet';
    show(el.connect, false);
    show(el.wallet, true);
    show(el.localTools, isLocal);
    show(el.onboardPanel, false);
    show(el.faucet, false);
    show(el.checkAccount, false);
    el.balance.textContent = '…';
    setStatus(el.status, '');
    resetSecretFields();
    if (isLocal) showBackupState((await localWallet()).isBackedUp());
    log(`Logged in as ${address}`);
  }

  async function showLoggedOut() {
    show(el.wallet, false);
    show(el.connect, true);
    resetSecretFields();
    // A key left on this device by "Log out" should be offered back, not
    // look like it vanished.
    let saved = null;
    try {
      // Checked first so that a new visitor doesn't download the Stellar SDK.
      if (localStorage.getItem('arbiter_local_wallet_secret')) saved = (await localWallet()).savedAddress();
    } catch {
      // storage blocked or key damaged: logging in will say so
    }
    el.quickStart.textContent = saved ? `Continue as ${shortAddress(saved)}` : 'Start in this browser';
  }

  function logout() {
    session.logout();
    onLogout();
    showLoggedOut();
  }

  el.logout.addEventListener('click', () => {
    const wasLocal = session.getWalletType() === 'local';
    logout();
    setStatus(el.connectStatus, wasLocal ? 'Logged out. Your wallet is still saved in this browser.' : 'Logged out.', 'ok');
  });

  // Logged out, removed or switched in another tab: start again from storage
  // rather than keep acting as a wallet the user has put away.
  window.addEventListener('storage', (evt) => {
    if (evt.key === null || (evt.key === 'arbiter_last_wallet' && addressIn(evt.newValue) !== session.getAddress())) window.location.reload();
  });

  el.copyAddress.addEventListener('click', () => copyText(session.getAddress(), el.status, 'Address copied.'));

  // --- Restore from a secret key -----------------------------------------

  let replaceConfirmed = false;

  function resetRestore() {
    replaceConfirmed = false;
    show(el.restoreConfirm, false);
    show(el.restoreCancel, false);
    el.restoreBtn.textContent = 'Restore wallet';
  }

  el.restoreForm.addEventListener('submit', (evt) => {
    evt.preventDefault();
    login(async () => {
      const { importLocalWallet } = await localWallet();
      try {
        importLocalWallet(el.restoreSecret.value, { replace: replaceConfirmed });
      } catch (err) {
        if (err.code !== 'WOULD_REPLACE') throw err;
        el.restoreConfirmText.textContent = err.message;
        show(el.restoreConfirm, true);
        show(el.restoreCancel, true);
        el.restoreBtn.textContent = 'Replace it';
        replaceConfirmed = true;
        return null;
      }
      resetRestore();
      el.restoreSecret.value = '';
      el.restoreBox.open = false;
      return session.quickStart();
    }, { status: el.restoreStatus });
  });
  // Consent was for the key that was in the field, not for a different one.
  el.restoreSecret.addEventListener('input', resetRestore);
  el.restoreCancel.addEventListener('click', () => {
    resetRestore();
    el.restoreSecret.value = '';
  });

  // --- Backup and removal (browser-held wallet only) ----------------------

  function showBackupState(done) {
    el.backupBox.open = !done;
    el.backupBox.classList.toggle('warning', !done);
    el.backupSummary.textContent = done ? 'Secret key (backed up)' : 'Back up your secret key';
    show(el.backedUp, !done);
  }

  function hideSecret() {
    el.backupSecret.type = 'password';
    el.backupSecret.value = '•'.repeat(24);
    el.reveal.textContent = 'Show';
    el.reveal.setAttribute('aria-pressed', 'false');
  }

  function resetSecretFields() {
    hideSecret();
    setStatus(el.backupStatus, '');
    el.backedUp.disabled = true;
    el.removeBox.open = false;
    el.removeConfirm.checked = false;
    el.remove.disabled = true;
  }

  el.reveal.addEventListener('click', async () => {
    if (el.backupSecret.type === 'text') return hideSecret();
    el.backupSecret.value = (await localWallet()).getLocalWalletSecret() || '';
    el.backupSecret.type = 'text';
    el.reveal.textContent = 'Hide';
    el.reveal.setAttribute('aria-pressed', 'true');
    el.backedUp.disabled = false;
  });

  el.copySecret.addEventListener('click', async () => {
    const ok = await copyText((await localWallet()).getLocalWalletSecret() || '', el.backupStatus, 'Copied. Paste it somewhere safe, then clear your clipboard.');
    if (ok) el.backedUp.disabled = false;
  });

  el.backedUp.addEventListener('click', async () => {
    (await localWallet()).markBackedUp();
    hideSecret();
    showBackupState(true);
    setStatus(el.status, 'Good. Your backup is marked as saved.', 'ok');
  });

  el.removeConfirm.addEventListener('change', () => { el.remove.disabled = !el.removeConfirm.checked; });
  el.remove.addEventListener('click', () => withBusy(el.remove, 'Removing…', el.status, async () => {
    const { removeLocalWallet } = await localWallet();
    if (session.getWalletType() !== 'local' || !el.removeConfirm.checked) return;
    removeLocalWallet();
    logout();
    setStatus(el.connectStatus, 'The wallet was removed from this browser.', 'ok');
  }));

  return {
    session,
    /** Call once, after the page has wired its own panels. */
    start: connectToServer,
    refreshAccount,
  };
}

function addressIn(saved) {
  try {
    return JSON.parse(saved)?.address ?? null;
  } catch {
    return null;
  }
}
