import './pwa.js';
import { BACKEND_URL } from './backendUrl.js';
import { askSandbox } from './sandboxAsk.js';
import { initWalletUi } from './walletUi.js';
import { createLog, setStatus, sentence, withBusy } from './ui.js';
import { formatUsdc } from './account.js';
import { messageOf, errorFromResponse } from './errors.js';
import { initPaidAskPanel } from './paidAskPanel.js';

const el = {
  paid: document.getElementById('panel-paid'),
  dashboard: document.getElementById('panel-dashboard'),
  nextStep: document.getElementById('paid-next-step'),
  btnRefresh: document.getElementById('btn-refresh'),
  statSpend: document.getElementById('stat-spend'),
  statCount: document.getElementById('stat-count'),
  statSuccess: document.getElementById('stat-success'),
  questionsStatus: document.getElementById('questions-status'),
  questionList: document.getElementById('question-list'),
  log: document.getElementById('log'),
};

let canPay = false;
const log = createLog(el.log);
const { session, start, refreshAccount } = initWalletUi({
  backendUrl: BACKEND_URL,
  log,
  onLogin: async ({ silent }) => {
    el.dashboard.classList.remove('hidden');
    el.paid.classList.remove('hidden');
    paidAsk.refresh();
    await loadQuestions({ silent });
  },
  onAccount: showNextStep,
  onServer: (state) => { document.getElementById('ask-submit').disabled = state === 'down'; },
  onLogout: () => {
    canPay = false;
    paidAsk.refresh();
    el.dashboard.classList.add('hidden');
    setStatus(el.questionsStatus, '');
    el.paid.classList.add('hidden');
    render({ questions: [], totalTracked: 0, successRate: null });
  },
});
const paidAsk = initPaidAskPanel({ session, backendUrl: BACKEND_URL, onSettled: () => {
  loadQuestions({ silent: true });
  refreshAccount();
} });

/** Paying needs a set-up wallet with test USDC in it. Until then the paid
 * form is replaced by the one thing to do next. Once shown it stays: the last
 * result must not vanish because that question used up the balance. */
function showNextStep({ ready, balance, canClaim }) {
  const unfinishedPayment = !document.getElementById('paid-resume').classList.contains('hidden');
  if (!canPay && ((ready && Number(balance) > 0) || unfinishedPayment)) {
    canPay = true;
    paidAsk.refresh();
  }
  document.getElementById('panel-paid-ask').classList.toggle('hidden', !canPay);
  el.nextStep.classList.toggle('hidden', canPay);
  if (!ready) el.nextStep.textContent = 'Next step: press “Set up my wallet” above. Then add test USDC and ask people here.';
  else if (canClaim) el.nextStep.textContent = 'Next step: get your free test USDC with the button above. Then you can ask people here.';
  else el.nextStep.textContent = 'Your wallet has no test USDC left. Send some to your address (copy it above) to ask people here.';
}

el.btnRefresh.addEventListener('click', () => withBusy(el.btnRefresh, 'Loading…', el.questionsStatus, async () => {
  await Promise.all([loadQuestions(), refreshAccount()]);
}));

/** `silent` is for page load: never surprise an extension user with a pop-up. */
async function loadQuestions({ silent = false } = {}) {
  const address = session.getAddress();
  if (!address) return;
  try {
    const res = await session.withSession(
      (token) => fetch(`${BACKEND_URL}/payers/${address}/questions?token=${encodeURIComponent(token)}`),
      { silent },
    );
    if (!res) {
      setStatus(el.questionsStatus, 'Press Refresh to load your questions. Your wallet will ask you to confirm it is you.');
      return;
    }
    if (!res.ok) throw await errorFromResponse(res, 'the server returned an error');
    const data = await res.json();
    if (session.getAddress() !== address) return; // logged out while loading
    render(data);
    setStatus(el.questionsStatus, '');
  } catch (err) {
    setStatus(el.questionsStatus, sentence(`could not load your questions: ${messageOf(err)}`), 'error');
    log(el.questionsStatus.textContent);
  }
}

function render(data) {
  // Refunded questions cost nothing, so they are not "spent".
  const spent = data.questions.filter((q) => q.outcome === 'resolved').reduce((sum, q) => sum + Number(q.amount || 0), 0);
  el.statSpend.textContent = `${formatUsdc(spent.toFixed(7))} USDC`;
  el.statCount.textContent = String(data.totalTracked);
  el.statSuccess.textContent = data.successRate === null ? '—' : `${Math.round(data.successRate * 100)}%`;

  el.questionList.replaceChildren();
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
  const parts = [q.tier, q.amount ? `${formatUsdc(q.amount)} USDC` : null];
  if (q.status === 'settled' && q.outcome === 'resolved') parts.push(`${Math.round(q.confidence * 100)}% confidence`);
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
  if (q.outcome === 'resolved') return { label: 'answered', cls: 'badge-resolved' };
  return { label: 'refunded', cls: 'badge-refunded' };
}

// --- Free sandbox ask (works with no wallet, e.g. on a phone) -------------
const askForm = document.getElementById('ask-form');
if (askForm) {
  const askInput = document.getElementById('ask-input');
  const askSubmit = document.getElementById('ask-submit');
  const askStatus = document.getElementById('ask-status');
  const askAnswer = document.getElementById('ask-answer');
  askForm.addEventListener('submit', (evt) => {
    evt.preventDefault();
    askAnswer.classList.add('hidden');
    askAnswer.textContent = '';
    setStatus(askStatus, 'Sending your sample question…');
    withBusy(askSubmit, 'Working…', askStatus, async () => {
      const r = await askSandbox(askInput.value, { base: BACKEND_URL, onProgress: (m) => setStatus(askStatus, m) });
      if (r.outcome === 'resolved') {
        setStatus(askStatus, 'Simulated answer. No real person saw this question.', 'ok');
        askAnswer.textContent = r.answer;
        askAnswer.classList.remove('hidden');
      } else {
        setStatus(askStatus, `The simulated workers did not agree, so a real question would be refunded${r.reason ? ` (${r.reason})` : ''}.`);
      }
    });
  });
}

start();
