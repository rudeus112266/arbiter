import './helpers/chainEnv.js';
import { claude } from './helpers/fakeClaude.js';

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chain } from './helpers/fakeChain.js';
import { ask, settled, workersAnswering, allOffline } from './helpers/ask.js';

beforeEach(() => {
  chain.reset();
  claude.calls = 0;
});
afterEach(allOffline);

const consensusOf = (ids, confidence = 0.99) => ['report_consensus', { consensus: 'four', confidence, matching_worker_ids: ids }];

test('Claude being sure about one lone answer is still not a quorum of three', async () => {
  claude.reply = consensusOf(workersAnswering(['four', null, null]).slice(0, 1));
  const job = await settled(await ask());
  assert.equal(claude.calls, 1);
  assert.equal(job.reconciliationMethod, 'claude');
  assert.equal(job.outcome, 'refunded');
  assert.equal(job.reason, 'only 1 of 3 verifiers answered in time');
  assert.equal(chain.count('resolve'), 0);
});

test('two paraphrases Claude matches out of three pay out', async () => {
  claude.reply = consensusOf(workersAnswering(['four', 'it is 4', null]).slice(0, 2));
  const job = await settled(await ask());
  assert.equal(job.reconciliationMethod, 'claude');
  assert.equal(job.outcome, 'resolved');
});

test('a quorum Claude has low confidence in still refunds on confidence', async () => {
  claude.reply = consensusOf(workersAnswering(['four', 'it is 4', 'IV']), 0.2);
  const job = await settled(await ask());
  assert.equal(job.outcome, 'refunded');
  assert.match(job.reason, /confidence 0\.20 below/);
});

test('the instant tier has no quorum and is unaffected', async () => {
  claude.reply = ['report_draft', { answer: 'four', confidence: 0.9 }];
  const job = await settled(await ask({ instant: true }));
  assert.equal(job.outcome, 'resolved');
  assert.equal(job.answer, 'four');
});

test('instant tier: a payout that landed but timed out for us is reported as paid', async () => {
  claude.reply = ['report_draft', { answer: 'four', confidence: 0.9 }];
  chain.behave.resolve = ['late'];
  const job = await settled(await ask({ instant: true }));
  assert.equal(job.outcome, 'resolved');
  assert.equal(job.answer, 'four');
  assert.equal(job.payoutTx, null);
  assert.ok(!chain.calls.includes('refund'));
});
