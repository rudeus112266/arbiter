import { createPaidAsk, describeOutcome } from './paidAsk.js';
import { messageOf } from './errors.js';
import { serverConfig } from './serverConfig.js';
import { setStatus, sentence } from './ui.js';

const $ = (id) => document.getElementById(id);
const usdc = (amount) => `${Number(amount)} USDC`;
const TIER_TEXT = {
  instant: 'AI draft, not checked by people',
  standard: 'needs 2 of 3 people to agree',
  express: 'needs 2 of 2 people to agree',
  priority: 'needs 3 of 5 people to agree',
};
const PEOPLE_NEEDED = { instant: 0, standard: 2, express: 2, priority: 3 };

/**
 * The paid ask panel on the buyer dashboard. The price is always shown and
 * confirmed before anything is signed. `onSettled` runs after every settled
 * question so the caller can refresh the history and balance.
 */
export function initPaidAskPanel({ session, backendUrl, onSettled = () => {} }) {
  const el = {
    form: $('paid-form'), question: $('paid-question'), tier: $('paid-tier'), quoteBtn: $('paid-quote'),
    people: $('paid-people'), confirm: $('paid-confirm'), price: $('paid-price'), refundRule: $('paid-refund-rule'), pay: $('paid-pay'), cancel: $('paid-cancel'),
    resume: $('paid-resume'), resumeText: $('paid-resume-text'), resumeBtn: $('paid-resume-btn'),
    status: $('paid-status'), result: $('paid-result'), title: $('paid-result-title'), answer: $('paid-answer'), detail: $('paid-detail'),
  };
  const calls = () => import('./contractCalls.js'); // brings in the Stellar SDK, so only when needed
  const ask = createPaidAsk({
    base: backendUrl,
    storage: { // looked up per call: a browser that blocks storage must fail here, before paying
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => localStorage.setItem(k, v),
      removeItem: (k) => localStorage.removeItem(k),
    },
    buildSubmitXdr: async (...args) => (await calls()).buildSubmitXdr(...args),
  });
  let quoted = null;
  let busy = false;

  const status = (text, kind) => setStatus(el.status, text, kind);
  const show = (node, visible) => node.classList.toggle('hidden', !visible);

  function render() {
    const address = session.getAddress();
    const pending = address && !busy ? ask.getPending(address) : null;
    show(el.resume, Boolean(pending));
    if (pending) el.resumeText.textContent = `Your payment for “${pending.question}” has not been finished.`;
    show(el.form, !quoted && !pending);
    show(el.confirm, Boolean(quoted) && !pending);
    for (const b of [el.quoteBtn, el.pay, el.cancel, el.resumeBtn]) b.disabled = busy;
    el.question.disabled = busy;
    el.tier.disabled = busy;
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      await fn();
    } catch (err) {
      status(sentence(messageOf(err)), 'error');
    } finally {
      busy = false;
      render();
    }
  }

  function showJob(address, job) {
    if (session.getAddress() !== address) return; // logged out or switched wallet meanwhile
    const { title, detail } = describeOutcome(job);
    status('');
    el.title.textContent = title;
    el.answer.textContent = job.answer || '';
    show(el.answer, Boolean(job.answer));
    el.detail.textContent = detail;
    show(el.result, true);
    el.question.value = '';
    onSettled();
  }

  el.form.addEventListener('submit', (evt) => {
    evt.preventDefault();
    run(async () => {
      show(el.result, false);
      status('Getting the price…');
      const expectedContractId = await (await calls()).getContractId();
      const [q] = await Promise.all([ask.quote(el.question.value, el.tier.value, { expectedContractId }), showPeople()]);
      quoted = q;
      el.price.textContent = `${usdc(quoted.amount)} (test money)`;
      el.refundRule.textContent = q.tier === 'instant'
        ? 'An AI writes the answer and no person checks it. You get a full refund if it cannot write one.'
        : 'You get a full refund if people do not agree on an answer.';
      el.pay.textContent = `Pay ${usdc(quoted.amount)}`;
      status(quoted.surgeMultiplier > 1 ? 'The price is higher than usual because few people are online.' : '');
    }).then(() => { if (quoted) el.pay.focus(); });
  });

  el.cancel.addEventListener('click', () => {
    quoted = null;
    status('Cancelled. Nothing was charged.');
    render();
    el.question.focus();
  });

  el.pay.addEventListener('click', () => run(async () => {
    const address = session.getAddress();
    const q = quoted;
    quoted = null; // a quote is used once, whatever happens next
    try {
      showJob(address, await ask.pay(q, {
        address,
        signTransaction: async (xdr) => (await session.signTransaction(xdr)).signedTxXdr,
        onProgress: status,
      }));
    } catch (err) {
      // The usual cause of a failed build, in words that say what to do.
      if (/balance is not sufficient|insufficient|Error\(Contract, #10\)|resulting balance/i.test(messageOf(err)) && !err.paid) {
        throw new Error('You do not have enough test USDC for this question. Nothing was charged.');
      }
      throw err;
    }
  }));

  el.resumeBtn.addEventListener('click', () => run(async () => {
    const address = session.getAddress();
    const job = await ask.resume(address, { onProgress: status });
    if (job) showJob(address, job);
  }));

  el.tier.addEventListener('change', showPeople);

  async function loadOptions() {
    showPeople();
    const config = await serverConfig.loadConfig();
    const tiers = (config.tiers || []).filter((t) => t.key !== 'instant' || config.instantAvailable);
    if (tiers.length) {
      const selected = el.tier.value;
      el.tier.replaceChildren(...tiers.map((t) => {
        const o = document.createElement('option');
        o.value = t.key;
        const wait = t.timeoutMs ? `, up to ${Math.round(t.timeoutMs / 1000)} s` : '';
        o.textContent = `${t.key[0].toUpperCase()}${t.key.slice(1)}: from ${usdc(t.amount)}, ${TIER_TEXT[t.key] || `${t.quorumSize} people`}${wait}`;
        return o;
      }));
      if (tiers.some((t) => t.key === selected)) el.tier.value = selected;
    }
  }

  /** Read again with every price: a stale count next to the Pay button misleads. */
  async function showPeople() {
    const stats = await fetch(`${backendUrl}/stats`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const n = stats?.onlineWorkers;
    const needed = PEOPLE_NEEDED[el.tier.value] ?? 2;
    if (typeof n !== 'number' || needed === 0) el.people.textContent = '';
    else if (n >= needed) el.people.textContent = `${n} people are online to answer.`;
    else el.people.textContent = `${n === 0 ? 'Nobody is' : n === 1 ? 'Only 1 person is' : `Only ${n} people are`} online to answer right now, so this question will most likely be refunded.`;
  }

  /** Call after login, logout and wallet changes. */
  function refresh() {
    quoted = null;
    status('');
    show(el.result, false);
    render();
    if (session.getAddress()) loadOptions();
  }
  return { refresh };
}
