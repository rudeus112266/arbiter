import './pwa.js';
import { BACKEND_URL } from './backendUrl.js';
import { askSandbox } from './sandboxAsk.js';
import { createSession } from './session.js';
import { messageOf, errorFromResponse } from './errors.js';
import { initPaidAskPanel } from './paidAskPanel.js';

const session = createSession({ backendUrl: BACKEND_URL, onStatus: log });

const el = {
  connect: document.getElementById('panel-connect'),
  dashboard: document.getElementById('panel-dashboard'),
  btnConnect: document.getElementById('btn-connect'),
  btnQuickStart: document.getElementById('btn-quick-start'),
  btnLogout: document.getElementById('btn-logout'),
  btnRefresh: document.getElementById('btn-refresh'),
  payerAddress: document.getElementById('payer-address'),
  statSpend: document.getElementById('stat-spend'),
  statCount: document.getElementById('stat-count'),
  statSuccess: document.getElementById('stat-success'),
  questionList: document.getElementById('question-list'),
  log: document.getElementById('log'),
};

function log(message) {
  const li = document.createElement('li');
  li.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  el.log.prepend(li);
}

const paidAsk = initPaidAskPanel({ session, backendUrl: BACKEND_URL, onSettled: () => loadQuestions({ silent: true }) });

function setConnectButtonsBusy(busy) {
  el.btnConnect.disabled = busy;
  el.btnQuickStart.disabled = busy;
}

async function login(start, { silent = false } = {}) {
  setConnectButtonsBusy(true);
  try {
    if (await start()) await onLoggedIn({ silent });
  } catch (err) {
    log(`Login failed: ${messageOf(err)}`);
  } finally {
    setConnectButtonsBusy(false);
  }
}

el.btnConnect.addEventListener('click', () => login(session.connectExtension));
el.btnQuickStart.addEventListener('click', () => login(session.quickStart));

el.btnLogout.addEventListener('click', () => {
  session.logout();
  paidAsk.refresh();
  el.connect.classList.remove('hidden');
  el.dashboard.classList.add('hidden');
  render({ questions: [], totalSpend: '0.00', totalTracked: 0, successRate: null });
  log('Logged out.');
});

async function onLoggedIn({ silent }) {
  const address = session.getAddress();
  el.payerAddress.textContent = address;
  el.connect.classList.add('hidden');
  el.dashboard.classList.remove('hidden');
  log(`Logged in as ${address}`);
  paidAsk.refresh();
  await loadQuestions({ silent });
}

el.btnRefresh.addEventListener('click', () => loadQuestions());

/** `silent` is for page load: never surprise an extension user with a pop-up. */
async function loadQuestions({ silent = false } = {}) {
  const address = session.getAddress();
  if (!address) return;
  el.btnRefresh.disabled = true;
  try {
    const res = await session.withSession(
      (token) => fetch(`${BACKEND_URL}/payers/${address}/questions?token=${encodeURIComponent(token)}`),
      { silent },
    );
    if (!res) {
      log('Press Refresh to load your questions (your wallet will ask you to sign).');
      return;
    }
    if (!res.ok) throw await errorFromResponse(res, 'the server returned an error');
    const data = await res.json();
    if (session.getAddress() !== address) return; // logged out while loading
    render(data);
    log(`Loaded ${data.questions.length} question(s) — this address has asked ${data.totalTracked} total.`);
  } catch (err) {
    log(`Could not load questions: ${messageOf(err)}`);
  } finally {
    el.btnRefresh.disabled = false;
  }
}

function render(data) {
  el.statSpend.textContent = `${data.totalSpend} USDC`;
  el.statCount.textContent = String(data.totalTracked);
  el.statSuccess.textContent = data.successRate === null ? '—' : `${Math.round(data.successRate * 100)}%`;

  el.questionList.innerHTML = '';
  if (data.questions.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted small';
    li.textContent = 'No questions yet.';
    el.questionList.appendChild(li);
    return;
  }

  for (const q of data.questions) {
    el.questionList.appendChild(renderQuestionItem(q));
  }
}

function renderQuestionItem(q) {
  const li = document.createElement('li');
  li.className = 'question-item';

  const row = document.createElement('div');
  row.className = 'row';

  const left = document.createElement('div');
  const qText = document.createElement('p');
  qText.className = 'q-text';
  qText.textContent = q.question || q.questionId;
  const qMeta = document.createElement('div');
  qMeta.className = 'q-meta';
  const parts = [q.tier, q.amount ? `${q.amount} USDC` : null];
  if (q.status === 'settled' && q.outcome === 'resolved') parts.push(`confidence ${q.confidence}`);
  qMeta.textContent = parts.filter(Boolean).join(' · ');
  left.append(qText, qMeta);

  const badge = document.createElement('span');
  const { label, cls } = describeStatus(q);
  badge.className = `badge ${cls}`;
  badge.textContent = label;

  row.append(left, badge);
  li.appendChild(row);
  return li;
}

function describeStatus(q) {
  if (q.status !== 'settled') return { label: 'in progress', cls: 'badge-pending' };
  if (q.outcome === 'resolved') return { label: 'resolved', cls: 'badge-resolved' };
  return { label: 'refunded', cls: 'badge-refunded' };
}

// --- Free sandbox ask (works with no wallet, e.g. on a phone) -------------
const askForm = document.getElementById('ask-form');
if (askForm) {
  const askInput = document.getElementById('ask-input');
  const askSubmit = document.getElementById('ask-submit');
  const askStatus = document.getElementById('ask-status');
  const askAnswer = document.getElementById('ask-answer');
  askForm.addEventListener('submit', async (evt) => {
    evt.preventDefault();
    askSubmit.disabled = true;
    askAnswer.classList.add('hidden');
    askAnswer.textContent = '';
    askStatus.textContent = 'Sending to the sandbox…';
    try {
      const r = await askSandbox(askInput.value, { base: BACKEND_URL, onProgress: (m) => { askStatus.textContent = m; } });
      if (r.outcome === 'resolved') {
        askStatus.textContent = `Resolved (sandbox) · confidence ${r.confidence}`;
        askAnswer.textContent = r.answer;
        askAnswer.classList.remove('hidden');
      } else {
        askStatus.textContent = `Refunded (sandbox) · ${r.reason || 'no consensus'}`;
      }
    } catch (err) {
      askStatus.textContent = `Couldn't get an answer: ${err.message}`;
    } finally {
      askSubmit.disabled = false;
    }
  });
}

login(session.restore, { silent: true });
