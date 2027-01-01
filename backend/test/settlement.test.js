import './helpers/chainEnv.js';

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chain } from './helpers/fakeChain.js';
import { ask, payer, settled, workersAnswering, allOffline } from './helpers/ask.js';
import { getReputation } from '../src/dispatch.js';
import { quorumReached, turnoutSufficient } from '../src/reconcile.js';
import { getStats } from '../src/stats.js';
import { getJobStatus } from '../src/oracle.js';
import { askMetered } from '../src/metered.js';
import { store } from '../src/store.js';

beforeEach(() => chain.reset());
afterEach(allOffline);

describe('quorum', () => {
  test('a strict majority of the quorum that was paid for', () => {
    const ids = (n) => Array.from({ length: n }, (_, i) => `w${i}`);
    for (const [quorum, needed] of [[1, 1], [2, 2], [3, 2], [4, 3], [5, 3]]) {
      assert.equal(quorumReached(ids(needed), quorum), true, `${needed} of ${quorum}`);
      assert.equal(quorumReached(ids(needed - 1), quorum), false, `${needed - 1} of ${quorum}`);
      assert.equal(turnoutSufficient(needed, quorum), true);
      assert.equal(turnoutSufficient(needed - 1, quorum), false);
    }
    assert.equal(quorumReached(['w1', 'w1'], 3), false, 'the same worker twice is one worker');
  });

  test('one answer out of three refunds, says why, and moves nobody\'s track record', async () => {
    const [alone] = workersAnswering(['four', null, null]);
    const job = await settled(await ask());
    assert.equal(job.outcome, 'refunded');
    assert.equal(job.reason, 'only 1 of 3 verifiers answered in time');
    assert.equal(chain.count('resolve'), 0);
    assert.equal(chain.count('refund'), 1);
    assert.deepEqual(await getReputation(alone), { matched: 0, total: 0 });
  });

  test('two matching answers out of three pay out', async () => {
    const ids = workersAnswering(['four', 'Four.', null]);
    const job = await settled(await ask());
    assert.equal(job.outcome, 'resolved');
    assert.deepEqual([...job.matchingWorkers].sort(), ids.slice(0, 2).sort());
    assert.equal(chain.count('refund'), 0);
  });

  test('one of two refunds; two of two pays', async () => {
    workersAnswering(['four', null]);
    assert.equal((await settled(await ask({ quorumSize: 2 }))).outcome, 'refunded');
    workersAnswering(['four']);
    assert.equal((await settled(await ask({ quorumSize: 2 }))).outcome, 'resolved');
  });

  test('two of five refunds even when they agree; three of five pays', async () => {
    workersAnswering(['four', 'four']);
    const thin = await settled(await ask({ quorumSize: 5 }));
    assert.equal(thin.outcome, 'refunded');
    assert.equal(thin.reason, 'only 2 of 5 verifiers answered in time');
    workersAnswering(['four']);
    assert.equal((await settled(await ask({ quorumSize: 5 }))).outcome, 'resolved');
  });

  test('a full turnout with no majority refunds as a disagreement', async () => {
    workersAnswering(['four', 'five', 'six']);
    const job = await settled(await ask());
    assert.equal(job.outcome, 'refunded');
    assert.equal(job.reason, 'only 1 of 3 verifiers agreed');
  });

  test('nobody answering keeps its own message', async () => {
    const job = await settled(await ask());
    assert.equal(job.outcome, 'refunded');
    assert.equal(job.reason, 'no workers answered in time');
  });
});

/** Runs one question that three workers agree on, and returns what moved. */
async function agreeing(arrange) {
  const before = await getStats();
  const ids = workersAnswering(['four', 'four', 'four']);
  arrange?.();
  const job = await settled(await ask());
  await new Promise((r) => setTimeout(r, 20)); // bookkeeping follows the report
  const after = await getStats();
  return {
    job,
    rep: await getReputation(ids[0]),
    resolved: after.totalResolved - before.totalResolved,
    refunded: after.totalRefunded - before.totalRefunded,
  };
}

describe('a settlement whose own result was lost', () => {
  test('ordinary payout: hash known, counted once', async () => {
    const r = await agreeing();
    assert.equal(r.job.outcome, 'resolved');
    assert.match(r.job.payoutTx, /^[0-9a-f]{64}$/);
    assert.deepEqual([r.resolved, r.refunded, r.rep], [1, 0, { matched: 1, total: 1 }]);
  });

  test('a server that is behind and does not know the platform account yet does not cost anyone the payout', async () => {
    workersAnswering(['four', 'four', 'four']);
    const id = await ask();
    chain.staleAccountReads = 3;
    const job = await settled(id);
    assert.equal(job.outcome, 'resolved');
    assert.equal(chain.count('resolve'), 1);
    assert.equal(chain.count('refund'), 0);
  });

  test('resolve() landed but timed out for us: reported as paid, counted once, no refund sent', async () => {
    const r = await agreeing(() => { chain.behave.resolve = ['late']; });
    assert.equal(r.job.outcome, 'resolved');
    assert.equal(r.job.answer, 'four');
    assert.equal(r.job.payoutTx, null);
    assert.equal(chain.count('resolve'), 1);
    assert.ok(!chain.calls.includes('refund'));
    assert.deepEqual([r.resolved, r.refunded, r.rep], [1, 0, { matched: 1, total: 1 }]);
  });

  test('resolve() landed, and the first look at the chain fails too: still reported as paid', async () => {
    const r = await agreeing(() => {
      chain.behave.resolve = ['late'];
      chain.readsFail = 1;
    });
    assert.equal(r.job.outcome, 'resolved');
    assert.deepEqual([r.resolved, r.refunded, r.rep], [1, 0, { matched: 1, total: 1 }]);
  });

  test('the chain cannot be read at all: no outcome is claimed', async () => {
    const r = await agreeing(() => {
      chain.behave.resolve = ['late'];
      chain.readsFail = Infinity;
    });
    assert.equal(r.job.outcome, 'settlement_unconfirmed');
    assert.match(r.job.reason, /could not be confirmed/);
    assert.deepEqual([r.resolved, r.refunded], [0, 0]);
  });

  test('resolve() never reached the network: refunded for real', async () => {
    const r = await agreeing(() => { chain.behave.resolve = ['drop', 'drop', 'drop']; });
    assert.equal(r.job.outcome, 'refunded');
    assert.match(r.job.refundTx, /^[0-9a-f]{64}$/);
    assert.deepEqual([r.resolved, r.refunded], [0, 1]);
  });

  test('neither call reached the network: still in escrow, and says so', async () => {
    const r = await agreeing(() => {
      chain.behave.resolve = ['drop', 'drop', 'drop'];
      chain.behave.refund = ['drop', 'drop', 'drop'];
    });
    assert.equal(r.job.outcome, 'refund_pending_timeout');
    assert.equal(r.job.autoRefundAfterLedgers > 0, true);
    assert.deepEqual([r.resolved, r.refunded], [0, 0]);
  });

  test('refund() landed but timed out for us: reported as refunded, counted once', async () => {
    const before = await getStats();
    chain.behave.refund = ['late'];
    const job = await settled(await ask()); // nobody online
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(job.outcome, 'refunded');
    assert.equal(job.refundTx, null);
    assert.equal(chain.count('refund'), 1);
    assert.equal((await getStats()).totalRefunded - before.totalRefunded, 1);
  });

  test('losing the race to a third-party refund keeps its own label', async () => {
    const ids = workersAnswering(['four', 'four', 'four']);
    const id = await ask();
    chain.questions.get(id).status = 'Refunded';
    const job = await settled(id);
    assert.equal(job.outcome, 'lost_race_to_timeout_refund');
    assert.equal(ids.length, 3);
  });

  test('a store failure while recording reputation cannot turn a payout into a refund', async () => {
    const real = store.set;
    store.set = async (key, ...rest) => {
      if (key.startsWith('rep:')) throw new Error('store down');
      return real.call(store, key, ...rest);
    };
    try {
      const r = await agreeing();
      assert.equal(r.job.outcome, 'resolved');
      assert.ok(!chain.calls.includes('refund'));
      assert.equal(r.resolved, 1);
    } finally {
      store.set = real;
    }
  });
});

describe('prepaid charge()', () => {
  test('a charge that landed but timed out for us still gets its question answered', async () => {
    workersAnswering(['four', 'four', 'four']);
    chain.behave.charge = ['late'];
    const { questionId } = await askMetered(payer, 'What is 2+2?', 'standard');
    assert.equal(chain.count('charge'), 1);
    assert.equal(chain.questions.get(questionId).payer, payer);
    assert.equal((await settled(questionId)).outcome, 'resolved');
  });

  test('a charge that never happened is still an error, and opens no job', async () => {
    chain.behave.charge = ['drop', 'drop', 'drop'];
    await assert.rejects(() => askMetered(payer, 'What is 2+2?', 'standard'), /socket hang up/);
    assert.equal(chain.questions.size, 0);
  });

  test('a charge nobody can confirm is an error, not a job', async () => {
    chain.behave.charge = ['late'];
    chain.readsFail = Infinity;
    await assert.rejects(() => askMetered(payer, 'What is 2+2?', 'standard'));
    const [id] = chain.questions.keys();
    assert.equal(await getJobStatus(id), null);
  });
});
