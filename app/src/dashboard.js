import './pwa.js';
import { BACKEND_URL } from './backendUrl.js';
import { askSandbox } from './sandboxAsk.js';
import { initWalletUi } from './walletUi.js';
import { createLog } from './ui.js';
import { messageOf, errorFromResponse } from './errors.js';
import { initPaidAskPanel } from './paidAskPanel.js';

const el = {
  dashboard: document.getElementById('panel-dashboard'),
  btnRefresh: document.getElementById('btn-refresh'),
  statSpend: document.getElementById('stat-spend'),
  statCount: document.getElementById('stat-count'),
  statSuccess: document.getElementById('stat-success'),
  questionList: document.getElementById('question-list'),
  log: document.getElementById('log'),
};

const log = createLog(el.log);
const { session, start } = initWalletUi({
  backendUrl: BACKEND_URL,
  log,
  onLogin: async ({ silent }) => {
    el.dashboard.classList.remove('hidden');
    paidAsk.refresh();
    await loadQuestions({ silent });
  },
  onLogout: () => {
    paidAsk.refresh();
    el.dashboard.classList.add('hidden');
    render({ questions: [], totalSpend: '0.00', totalTracked: 0, successRate: null });
  },
});
const paidAsk = initPaidAskPanel({ session, backendUrl: BACKEND_URL, onSettled: () => loadQuestions({ silent: true }) });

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

start();
