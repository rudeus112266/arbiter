import './pwa.js';
import { NETWORK_PASSPHRASE } from './session.js';
import { initWalletUi } from './walletUi.js';
import { $, show, setStatus, withBusy, createLog, sentence } from './ui.js';
import { messageOf, errorFromResponse, isNetworkError } from './errors.js';
import { createDispatchStream } from './dispatchStream.js';
import { createQuestionQueue } from './questionQueue.js';
import { formatUsdc } from './account.js';
import { serverConfig } from './serverConfig.js';
import { stroopsFromUsdcInput } from './units.js';
import { initBankWithdraw } from './anchor.js';
import { BACKEND_URL } from './backendUrl.js';

const USDC_ASSET_CODE = import.meta.env.VITE_USDC_ASSET_CODE || 'USDC';
const EARNINGS_REFRESH_MS = 20_000;

const el = {
  online: $('panel-online'), toggle: $('btn-toggle'), workerStatus: $('worker-status'), onlineStatus: $('online-status'), categories: $('category-picker'),
  question: $('panel-question'), questionText: $('question-text'), questionMore: $('question-more'), timerBar: $('timer-bar'), timerText: $('timer-text'),
  answerForm: $('answer-form'), answerInput: $('answer-input'), answerBtn: $('btn-answer'), answerStatus: $('answer-status'),
  earnings: $('panel-earnings'), owed: $('owed-amount'), stake: $('stake-amount'), trackRecord: $('track-record-summary'), earningsStatus: $('earnings-status'),
  withdraw: $('btn-withdraw'), withdrawBank: $('btn-withdraw-bank'), bankStatus: $('bank-withdraw-status'), beneficiary: $('withdraw-beneficiary-input'),
  stakeForm: $('stake-form'), stakeInput: $('stake-input'), stakeBtn: $('btn-stake'), stakeStatus: $('stake-status'),
  pushRow: $('push-row'), push: $('btn-enable-push'), pushStatus: $('push-status'),
};

const log = createLog($('log'));
const api = (path) => `${BACKEND_URL}${path}`;
const postJson = (path, body) => fetch(api(path), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const { session, start, refreshAccount } = initWalletUi({
  backendUrl: BACKEND_URL,
  log,
  onLogin: showPushState,
  onAccount: ({ ready }) => {
    show(el.online, ready);
    show(el.earnings, ready);
    if (ready) startEarningsRefresh();
  },
  onLogout: () => {
    stream.stop();
    clearQuestions();
    stopEarningsRefresh();
    unsubscribeFromPush();
    for (const node of [el.onlineStatus, el.answerStatus, el.earningsStatus, el.stakeStatus]) setStatus(node, '');
    show(el.online, false);
    show(el.earnings, false);
  },
});

// --- Go online / offline ----------------------------------------------------

const selectedCategories = () => [...el.categories.querySelectorAll('input:checked')].map((c) => c.value);

const stream = createDispatchStream({
  openStream: (signal, { first }) => session.withSession((token) => {
    const qs = new URLSearchParams({ worker: session.getAddress(), token });
    const categories = selectedCategories();
    if (categories.length) qs.set('categories', categories.join(','));
    return fetch(api(`/app/events?${qs}`), { signal, headers: { Accept: 'text/event-stream' }, cache: 'no-store' });
  }, { silent: !first }), // only the user's own click may open a wallet pop-up
  onEvent: (event, data) => { if (event === 'question') onQuestion(data); },
  onState: showStreamState,
});

const STREAM_TEXT = {
  connecting: 'Connecting…',
  online: 'Online. Keep this page open; questions appear here.',
  reconnecting: 'Connection lost. Reconnecting…',
  stopped: 'Offline',
};

function showStreamState(state, reason, detail) {
  const active = state !== 'stopped';
  el.workerStatus.textContent = STREAM_TEXT[state];
  el.workerStatus.dataset.state = state;
  el.toggle.textContent = active ? 'Go offline' : 'Go online';
  el.toggle.classList.toggle('secondary', active);
  el.categories.disabled = active; // topics are sent when connecting
  if (state === 'online') setStatus(el.onlineStatus, '');
  if (reason === 'login') setStatus(el.onlineStatus, 'Your login has expired. Press Go online to log in again.', 'error');
  if (reason === 'refused') setStatus(el.onlineStatus, sentence(`could not go online: ${detail ? messageOf(detail) : 'the server refused the connection'}`), 'error');
  log(reason === 'refused' ? el.onlineStatus.textContent : STREAM_TEXT[state]);
}

el.toggle.addEventListener('click', () => {
  if (el.workerStatus.dataset.state && el.workerStatus.dataset.state !== 'stopped') {
    stream.stop();
    clearQuestions();
  } else {
    setStatus(el.onlineStatus, '');
    stream.start();
  }
});

window.addEventListener('online', stream.nudge);
document.addEventListener('visibilitychange', () => { if (!document.hidden) stream.nudge(); });

// --- Question / answer flow --------------------------------------------------

const queue = createQuestionQueue();
const PAGE_TITLE = document.title;
let shownId = null;
let sending = false;
let ticker = null;

function onQuestion(data) {
  if (!data?.questionId || typeof data.question !== 'string' || !(data.expiresInMs > 0)) return;
  const wasIdle = !queue.current();
  if (!queue.add(data)) return;
  log(`New question: “${data.question}”`);
  if (wasIdle) setStatus(el.answerStatus, ''); // about the previous question
  renderQuestion();
  if (wasIdle) el.question.scrollIntoView({ block: 'nearest' });
}

/** Shows the current question. Touches the answer box only when the question
 * changed, so whatever the worker is typing is never disturbed. */
function renderQuestion() {
  const q = queue.current();
  if (q && q.questionId !== shownId) {
    shownId = q.questionId;
    el.questionText.textContent = q.question;
    el.answerInput.value = '';
    if (!ticker) ticker = setInterval(tick, 200);
  }
  if (!q) {
    shownId = null;
    clearInterval(ticker);
    ticker = null;
  }
  show(el.answerForm, Boolean(q));
  show($('question-live'), Boolean(q));
  show(el.question, Boolean(q) || Boolean(el.answerStatus.textContent));
  const more = queue.waitingCount();
  el.questionMore.textContent = more ? `${more} more waiting` : '';
  document.title = q ? `(${more + 1}) New question · Arbiter` : PAGE_TITLE;
  el.answerInput.disabled = sending;
  el.answerBtn.disabled = sending;
  tick();
}

function tick() {
  const q = queue.current();
  if (!q) return;
  const left = queue.remaining();
  el.timerBar.style.width = `${left * 100}%`;
  el.timerText.textContent = `${Math.ceil((left * q.totalMs) / 1000)} seconds left`;
  // While an answer is on its way, its own reply decides what happens next.
  if (left > 0 || sending) return;
  setStatus(el.answerStatus, 'Time ran out on that question.');
  log('A question timed out before you answered.');
  queue.finish(q.questionId);
  renderQuestion();
}

function clearQuestions() {
  queue.clear();
  setStatus(el.answerStatus, '');
  renderQuestion();
}

el.answerForm.addEventListener('submit', async (evt) => {
  evt.preventDefault();
  const q = queue.current();
  const answer = el.answerInput.value.trim();
  if (!q || !answer || sending) return;

  sending = true;
  setStatus(el.answerStatus, 'Sending your answer…');
  renderQuestion();
  const workerId = session.getAddress();
  try {
    const res = await session.withSession((token) => postJson('/app/answer', { questionId: q.questionId, workerId, answer, token }));
    if (session.getAddress() !== workerId) return; // logged out meanwhile
    if (res.status === 409) setStatus(el.answerStatus, 'Too late: that question is already closed.');
    else if (!res.ok) throw await errorFromResponse(res, 'the server did not accept your answer');
    else setStatus(el.answerStatus, 'Answer sent. If it matches the others, your earnings go up shortly.', 'ok');
    queue.finish(q.questionId);
  } catch (err) {
    setStatus(el.answerStatus, sentence(`not sent: ${messageOf(err)}`), 'error');
  } finally {
    sending = false;
    log(el.answerStatus.textContent);
    renderQuestion();
    if (queue.current()) el.answerInput.focus();
  }
});

// --- Earnings & staking -------------------------------------------------
// Matching answers are CREDITED on-chain (accrued-balance settlement), not
// paid out per-question: withdraw() collects everything in one go when the
// worker chooses. Staking is an optional credibility bond (losing answers
// forfeit a slice of it); never required to take part.

let earningsTimer = null;

function startEarningsRefresh() {
  if (!earningsTimer) earningsTimer = setInterval(() => { if (!document.hidden) refreshEarnings(); }, EARNINGS_REFRESH_MS);
  refreshEarnings();
}

function stopEarningsRefresh() {
  clearInterval(earningsTimer);
  earningsTimer = null;
  earningsRead = null;
  for (const node of [el.owed, el.stake]) node.textContent = '…';
  renderTrackRecord({ total: 0 });
}

let earningsRead = null; // one read at a time, however slow the network is

function refreshEarnings() {
  if (!earningsRead) {
    const mine = readEarnings().finally(() => { if (earningsRead === mine) earningsRead = null; });
    earningsRead = mine;
  }
  return earningsRead;
}

async function readEarnings() {
  const address = session.getAddress();
  if (!address) return;
  // Each number appears as soon as it arrives; a slow one holds up no other.
  const read = async (what, render) => {
    const res = await fetch(api(`/workers/${address}/${what}`), { signal: AbortSignal.timeout(45_000) });
    if (!res.ok) throw await errorFromResponse(res, `could not read ${what}`);
    const data = await res.json();
    if (session.getAddress() === address) render(data);
  };
  const results = await Promise.allSettled([
    read('owed', ({ owed }) => { el.owed.textContent = `${formatUsdc(owed)} test USDC`; }),
    read('stake', ({ stake }) => { el.stake.textContent = `${formatUsdc(stake)} test USDC`; }),
    read('reputation', renderTrackRecord),
  ]);
  if (session.getAddress() !== address) return;
  // Old numbers stay on screen, so say that they are old.
  const stale = 'Could not update your earnings just now. Trying again shortly.';
  if (results.some((r) => r.status === 'rejected')) setStatus(el.earningsStatus, stale, 'error');
  else if (el.earningsStatus.textContent === stale) setStatus(el.earningsStatus, '');
}

function renderTrackRecord({ matched, total, matchRatio }) {
  el.trackRecord.textContent = total
    ? `${matched} of ${total} answers agreed with the group (${Math.round(matchRatio * 100)}%)`
    : 'No answers yet.';
}

/** A relay call that got no clear reply may still have gone through. */
async function relay(path, body, what) {
  let res;
  try {
    res = await postJson(path, body);
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    throw new Error(`no reply from the server. Check your balance in a minute before you ${what} again.`);
  }
  if (res.ok) return res.json();
  const err = await errorFromResponse(res, `could not ${what}`);
  if (res.status >= 500) err.message += `. Check your balance in a minute before you ${what} again.`;
  throw err;
}

el.withdraw.addEventListener('click', () => withBusy(el.withdraw, 'Withdrawing…', el.earningsStatus, async () => {
  setStatus(el.earningsStatus, '');
  const address = session.getAddress();
  // Blank pays your own wallet. Filled in, the payout goes straight to that
  // address without passing through this one.
  const beneficiary = el.beneficiary.value.trim();
  if (beneficiary && !(await import('./localWallet.js')).isAddress(beneficiary)) {
    throw new Error('that payout address is not a valid Stellar address. It starts with G and has 56 characters.');
  }

  const owedRes = await fetch(api(`/workers/${address}/owed`));
  if (!owedRes.ok) throw await errorFromResponse(owedRes, 'could not look up your earnings');
  const { owedStroops, owed } = await owedRes.json();
  if (BigInt(owedStroops) <= 0n) throw new Error('there is nothing to withdraw yet.');

  setStatus(el.earningsStatus, 'Preparing the withdrawal…');
  const { buildWithdrawXdr, buildWithdrawToXdr } = await import('./contractCalls.js');
  const xdr = beneficiary ? await buildWithdrawToXdr(address, beneficiary, owedStroops) : await buildWithdrawXdr(address, owedStroops);
  const { signedTxXdr } = await session.signTransaction(xdr);
  const { hash } = await relay('/sponsor/withdraw', {
    xdr: signedTxXdr,
    workerAddress: address,
    amountStroops: owedStroops,
    ...(beneficiary ? { beneficiaryAddress: beneficiary } : {}),
  }, 'withdraw');
  setStatus(el.earningsStatus, `${formatUsdc(owed)} test USDC sent to ${beneficiary || 'your wallet'}.`, 'ok');
  log(`${el.earningsStatus.textContent} Transaction ${hash}`);
  await earningsRead; // may hold numbers from before this transaction
  await Promise.all([refreshEarnings(), refreshAccount()]);
}));

el.stakeForm.addEventListener('submit', (evt) => {
  evt.preventDefault();
  withBusy(el.stakeBtn, 'Staking…', el.stakeStatus, async () => {
    setStatus(el.stakeStatus, '');
    const address = session.getAddress();
    const amountStroops = stroopsFromUsdcInput(el.stakeInput.value);
    if (amountStroops <= 0n) throw new Error('enter an amount above zero.');
    setStatus(el.stakeStatus, 'Preparing your stake…');
    const { buildStakeXdr } = await import('./contractCalls.js');
    const { signedTxXdr } = await session.signTransaction(await buildStakeXdr(address, amountStroops));
    const { hash } = await relay('/sponsor/stake', { xdr: signedTxXdr, workerAddress: address, amountStroops: amountStroops.toString() }, 'stake');
    setStatus(el.stakeStatus, `${formatUsdc(el.stakeInput.value.trim())} test USDC staked.`, 'ok');
    log(`${el.stakeStatus.textContent} Transaction ${hash}`);
    el.stakeInput.value = '';
    await earningsRead; // may hold numbers from before this transaction
    await Promise.all([refreshEarnings(), refreshAccount()]);
  });
});

initBankWithdraw({
  button: el.withdrawBank,
  status: el.bankStatus,
  getAddress: session.getAddress,
  getWallet: () => session,
  getArbiterSessionToken: session.ensureSession,
  networkPassphrase: NETWORK_PASSPHRASE,
  assetCode: USDC_ASSET_CODE,
});

// --- Push notifications ---------------------------------------------------
// Supplements the live feed for workers who want to hear about
// longer-timeout questions without watching the page. Never required.

const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function currentSubscription() {
  if (!pushSupported) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return registration ? registration.pushManager.getSubscription() : null;
}

function renderPush(on) {
  el.pushStatus.textContent = on
    ? 'On. You may be notified about longer questions while this page is closed.'
    : 'Off. Questions only reach you while this page is open.';
  show(el.push, !on);
}

async function showPushState() {
  const { pushEnabled } = await serverConfig.loadConfig();
  show(el.pushRow, pushSupported && pushEnabled !== false);
  renderPush(Boolean(await currentSubscription().catch(() => null)));
}

/** Logging out ends notifications too; the server drops the dead
 * subscription the next time it tries to use it. */
async function unsubscribeFromPush() {
  try {
    await (await currentSubscription())?.unsubscribe();
  } catch {
    // nothing the user can do about it
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

el.push.addEventListener('click', () => withBusy(el.push, 'Turning on…', el.pushStatus, async () => {
  const keyRes = await fetch(api('/push/vapid-public-key'));
  if (!keyRes.ok) throw new Error('this server does not send notifications.');
  const { publicKey } = await keyRes.json();

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('notifications are blocked for this site in your browser settings.');

  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });

  // The server asks for proof of address control here as well: a
  // subscription redirects this worker's notifications.
  try {
    const address = session.getAddress();
    const res = await session.withSession((token) => postJson(`/workers/${address}/push-subscribe`, {
      subscription: subscription.toJSON(), categories: selectedCategories(), token,
    }));
    if (!res.ok) throw await errorFromResponse(res, 'could not turn on notifications');
  } catch (err) {
    await subscription.unsubscribe().catch(() => {}); // or it would show as "On" after a reload
    throw err;
  }
  renderPush(true);
}));

start();
