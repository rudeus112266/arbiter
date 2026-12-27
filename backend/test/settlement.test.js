import './helpers/chainEnv.js';

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chain } from './helpers/fakeChain.js';
import { ask, settled, workersAnswering, allOffline } from './helpers/ask.js';
import { getReputation } from '../src/dispatch.js';
import { quorumReached, turnoutSufficient } from '../src/reconcile.js';
import { getStats } from '../src/stats.js';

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

describe('stats after a settlement', () => {
  test('one resolved question counts once', async () => {
    const before = await getStats();
    const ids = workersAnswering(['four', 'four', 'four']);
    await settled(await ask());
    await new Promise((r) => setTimeout(r, 20));
    const after = await getStats();
    assert.equal(after.totalResolved - before.totalResolved, 1);
    assert.equal(after.totalRefunded, before.totalRefunded);
    assert.deepEqual(await getReputation(ids[0]), { matched: 1, total: 1 });
  });
});
