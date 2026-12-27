import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaidAsk, describeOutcome } from './paidAsk.js';

const QUOTE = { questionId: '7', amountStroops: '2500000', amount: '0.2500000', tier: 'standard', contractId: 'C1' };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const A = 'GPAYER';

/** Fake clock, storage and server. `routes` maps "METHOD path" to a function of the call count. */
function setup(routes) {
  let t = 1_000_000;
  const data = new Map();
  const calls = [];
  const counts = {};
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  const ask = createPaidAsk({
    storage,
    buildSubmitXdr: async (...args) => { calls.push(['build', ...args]); return 'XDR'; },
    now: () => t,
    sleepFn: async (ms) => { t += ms; },
    fetchFn: async (url, opts = {}) => {
      const paid = opts.headers?.['X-Question-Id'] ? ' paid' : '';
      const k = `${opts.method || 'GET'} ${url}${paid}`;
      calls.push([k, opts]);
      counts[k] = (counts[k] || 0) + 1;
      if (!routes[k]) throw new Error(`unexpected ${k}`);
      return routes[k](counts[k]);
    },
  });
  const pay = (extra = {}) => ask.pay({ ...QUOTE, question: 'q' }, { address: A, signTransaction: async (x) => `signed-${x}`, ...extra });
  return { ask, pay, calls, storage, n: (k) => counts[k] || 0 };
}
const settled = { status: 'settled', outcome: 'resolved', answer: '4' };
const happy = () => ({
  'POST /sponsor/pay': () => reply(200, { hash: 'h' }),
  'POST /oracle paid': () => reply(202, { jobId: '7' }),
  'GET /oracle/7': (i) => (i === 1 ? reply(404, {}) : reply(200, settled)),
});

test('quote returns the price and never pays', async () => {
  const s = setup({ 'POST /oracle': () => reply(402, QUOTE) });
  assert.equal((await s.ask.quote(' q ', 'standard', { expectedContractId: 'C1' })).question, 'q');
  assert.equal(s.calls.length, 1);
});

test('quote rejects an empty question, a wrong contract, a wrong tier, a bad amount and server errors', async () => {
  const q = (body, status = 402) => setup({ 'POST /oracle': () => reply(status, body) }).ask.quote('q', 'standard', { expectedContractId: 'C1' });
  await assert.rejects(() => setup({}).ask.quote('  ', 'standard'), /Type a question/);
  await assert.rejects(() => q({ ...QUOTE, contractId: 'EVIL' }), /unexpected payment contract/);
  await assert.rejects(() => q({ ...QUOTE, tier: 'priority' }), /different option/);
  await assert.rejects(() => q({ ...QUOTE, amountStroops: '-5' }), /invalid price/);
  await assert.rejects(() => q({ ...QUOTE, amountStroops: '0' }), /invalid price/);
  await assert.rejects(() => q({ error: 'busy' }, 503), /busy/);
});

test('happy path pays once, returns the answer and clears the saved ask', async () => {
  const s = setup(happy());
  assert.equal((await s.pay()).answer, '4');
  assert.equal(s.n('POST /sponsor/pay'), 1);
  assert.deepEqual(s.calls[0], ['build', A, '7', '2500000']);
  assert.equal(s.ask.getPending(A), null);
});

test('a rejected signature leaves nothing pending and sends nothing', async () => {
  const s = setup({});
  await assert.rejects(() => s.pay({ signTransaction: async () => { throw new Error('declined'); } }), /declined/);
  assert.equal(s.ask.getPending(A), null);
});

test('the question id is saved before the payment is sent', async () => {
  const r = happy();
  let savedAtSend;
  const s = setup({ ...r, 'POST /sponsor/pay': () => { savedAtSend = s.ask.getPending(A)?.questionId; return reply(200, {}); } });
  await s.pay();
  assert.equal(savedAtSend, '7');
});

test('a lost or failed relay reply still finds the payment that landed', async () => {
  for (const relay of [() => { throw new Error('network'); }, () => reply(400, { error: 'timed out' })]) {
    const s = setup({ ...happy(), 'POST /sponsor/pay': relay });
    assert.equal((await s.pay()).answer, '4');
    assert.equal(s.n('POST /sponsor/pay'), 1);
  }
});

test('says "not charged" only after the signed payment can no longer land', async () => {
  const s = setup({
    'POST /sponsor/pay': () => reply(400, { error: 'insufficient balance' }),
    'GET /oracle/7': () => reply(404, {}),
    'POST /oracle paid': () => reply(402, { reason: 'payment not yet visible on-chain' }),
  });
  await assert.rejects(() => s.pay(), (e) => e.paid === 'no' && /not charged.*insufficient balance/.test(e.message));
  assert.ok(s.n('POST /oracle paid') >= 15, 'kept checking for the whole validity window');
  assert.equal(s.ask.getPending(A), null);
});

test('backend down after paying: never claims "not charged", keeps the ask, resume finishes it, no second payment', async () => {
  const r = { ...happy(), 'GET /oracle/7': () => { throw new Error('down'); } };
  const s = setup(r);
  await assert.rejects(() => s.pay(), (e) => e.paid === 'maybe' && /Do not pay again/.test(e.message));
  await assert.rejects(() => s.pay(), /earlier payment is still being checked/);
  r['GET /oracle/7'] = () => reply(200, settled);
  assert.equal((await s.ask.resume(A)).answer, '4');
  assert.equal(s.n('POST /sponsor/pay'), 1);
  assert.equal(s.ask.getPending(A), null);
});

test('429 from the relay is a definite no', async () => {
  const s = setup({ 'POST /sponsor/pay': () => reply(429, {}) });
  await assert.rejects(() => s.pay(), (e) => e.paid === 'no');
  assert.equal(s.ask.getPending(A), null);
});

test('an expired question says it may have been charged', async () => {
  const s = setup({ ...happy(), 'GET /oracle/7': () => reply(404, {}), 'POST /oracle paid': () => reply(400, { reason: 'unknown or expired questionId' }) });
  await assert.rejects(() => s.pay(), (e) => e.paid === 'maybe' && /question 7/.test(e.message));
});

test('a paid job that is slow to settle stays resumable', async () => {
  const s = setup({ ...happy(), 'GET /oracle/7': (i) => (i === 1 ? reply(404, {}) : reply(202, { status: 'awaiting_workers' })) });
  await assert.rejects(() => s.pay(), (e) => e.paid === 'yes');
  assert.equal(s.ask.getPending(A).questionId, '7');
});

test('blocked storage stops the flow before any money moves; corrupt storage is ignored', async () => {
  const s = setup(happy());
  s.storage.setItem = () => { throw new Error('quota'); };
  await assert.rejects(() => s.pay(), /quota/);
  assert.equal(s.n('POST /sponsor/pay'), 0);
  s.storage.getItem = () => '{bad';
  assert.equal(s.ask.getPending(A), null);
  assert.equal(await s.ask.resume(A), null);
});

test('describeOutcome never calls an unknown or failed refund a success', () => {
  assert.equal(describeOutcome({ outcome: 'resolved', matchingWorkers: ['a', 'b'], quorumSize: 3 }).detail, '2 of 3 people agreed');
  assert.match(describeOutcome({ outcome: 'resolved', reconciliationMethod: 'llm-draft' }).title, /not checked by people/);
  assert.equal(describeOutcome({ outcome: 'lost_race_to_timeout_refund' }).kind, 'refunded');
  assert.equal(describeOutcome({ outcome: 'refund_pending_timeout', questionId: '7' }).kind, 'pending');
  assert.equal(describeOutcome({ outcome: 'new_thing' }).kind, 'pending');
});
