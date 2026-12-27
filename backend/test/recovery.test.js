import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverAbandonedJobs, isAbandoned, fulfillAfterPayment } from '../src/recovery.js';

const NOW = 10_000_000;
const old = { status: 'awaiting_workers', createdAt: NOW - 400_000, timeoutMs: 45_000 };

function deps(jobs, chain, over = {}) {
  const log = { refunds: [], stats: 0 };
  const claimed = new Set();
  return {
    log, jobs,
    getKnownJobIds: async () => Object.keys(jobs),
    getJob: async (id) => jobs[id],
    updateJob: async (id, p) => { jobs[id] = { ...jobs[id], ...p }; },
    getQuestionOnChain: async (id) => (chain[id] ? { status: chain[id] } : null),
    refundQuestion: async (id) => { log.refunds.push(id); return { hash: `h${id}` }; },
    incrementStat: async () => { log.stats += 1; },
    claim: async (id) => !claimed.has(id) && Boolean(claimed.add(id)),
    now: () => NOW,
    ...over,
  };
}

test('only old, unsettled, real questions count as abandoned', () => {
  assert.equal(isAbandoned(old, NOW), true);
  assert.equal(isAbandoned({ ...old, createdAt: NOW - 160_000 }, NOW), false, 'still inside window + grace');
  assert.equal(isAbandoned({ ...old, status: 'settled' }, NOW), false);
  assert.equal(isAbandoned({ ...old, status: 'settled', outcome: 'refunded' }, NOW), false);
  assert.equal(isAbandoned({ ...old, status: 'settled', outcome: 'refund_pending_timeout' }, NOW), true, 'money still in escrow');
  assert.equal(isAbandoned({ ...old, status: 'settled', outcome: 'settlement_unconfirmed' }, NOW), true, 'fate unknown');
  assert.equal(isAbandoned({ ...old, sandbox: true }, NOW), false);
  assert.equal(isAbandoned(null, NOW), false);
});

test('refunds a question still pending on-chain, exactly once', async () => {
  const d = deps({ 1: old }, { 1: 'pending' });
  assert.deepEqual(await recoverAbandonedJobs(d), ['1']);
  assert.deepEqual(await recoverAbandonedJobs(d), []);
  assert.deepEqual(d.log.refunds, ['1']);
  assert.equal(d.jobs[1].outcome, 'refunded');
  assert.equal(d.jobs[1].refundTx, 'h1');
  assert.equal(d.log.stats, 1);
});

test('two passes at the same moment refund once', async () => {
  const d = deps({ 1: old }, { 1: 'pending' });
  await Promise.all([recoverAbandonedJobs(d), recoverAbandonedJobs(d)]);
  assert.equal(d.log.refunds.length, 1);
});

test('reports what the chain says when it already settled, without another transaction', async () => {
  const d = deps({ 1: old, 2: old }, { 1: 'resolved', 2: 'refunded' });
  await recoverAbandonedJobs(d);
  assert.equal(d.jobs[1].outcome, 'resolved');
  assert.equal(d.jobs[2].outcome, 'refunded');
  assert.deepEqual(d.log.refunds, []);
  assert.equal(d.log.stats, 2);
});

test('an unreadable question is left alone, and one failure does not stop the rest', async () => {
  const d = deps({ 1: old, 2: old, 3: old }, { 2: 'pending', 3: 'pending' });
  const refund = d.refundQuestion;
  d.refundQuestion = async (id) => { if (id === '2') throw new Error('rpc'); return refund(id); };
  assert.deepEqual(await recoverAbandonedJobs(d), ['3']);
  assert.equal(d.jobs[1].status, 'awaiting_workers');
  assert.equal(d.jobs[2].status, 'awaiting_workers');
});

test('a store failure is logged, not thrown', async () => {
  assert.deepEqual(await recoverAbandonedJobs(deps({}, {}, { getKnownJobIds: async () => { throw new Error('redis'); } })), []);
});

test('a sponsored payment starts work without the browser, waiting out ledger lag', async () => {
  let n = 0;
  const started = [];
  const verify = async () => (++n < 3 ? { ok: false, reason: 'payment not yet visible on-chain' } : { ok: true, pending: {}, tier: {}, payerAddress: 'G' });
  assert.equal(await fulfillAfterPayment('9', { verify, start: async (id) => started.push(id), sleep: async () => {} }), true);
  assert.deepEqual(started, ['9']);
});

test('it gives up on a definite no and after the last try, without throwing', async () => {
  const start = async () => assert.fail('must not start');
  let n = 0;
  assert.equal(await fulfillAfterPayment('9', { verify: async () => { n += 1; return { ok: false, reason: 'amount is below the quoted price' }; }, start, sleep: async () => {} }), false);
  assert.equal(n, 1);
  assert.equal(await fulfillAfterPayment('9', { verify: async () => { throw new Error('rpc'); }, start, sleep: async () => {} }), false);
});

test('a refund that could not be sent earlier is sent by a later pass, once', async () => {
  const d = deps({ 1: { ...old, status: 'settled', outcome: 'refund_pending_timeout' } }, { 1: 'pending' });
  await recoverAbandonedJobs(d);
  await recoverAbandonedJobs(d);
  assert.deepEqual(d.log.refunds, ['1']);
  assert.equal(d.jobs[1].outcome, 'refunded');
});
