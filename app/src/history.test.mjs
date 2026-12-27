import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeStatus, describeDetails } from './history.js';

const label = (outcome, extra) => describeStatus({ status: 'settled', outcome, ...extra }).label;

test('only a completed refund is called refunded', () => {
  assert.equal(label('refunded', { refundTx: null }), 'refunded');
  assert.equal(label('lost_race_to_timeout_refund'), 'refunded');
  for (const outcome of ['settlement_unconfirmed', 'refund_pending_timeout', 'something_new', undefined]) {
    assert.notEqual(label(outcome), 'refunded', outcome);
  }
  assert.equal(label('settlement_unconfirmed'), 'being confirmed');
  assert.equal(describeStatus({ status: 'collecting' }).label, 'in progress');
});

test('answers are told apart from AI drafts, with or without a payout hash', () => {
  assert.equal(label('resolved', { payoutTx: null }), 'answered');
  assert.equal(label('resolved', { reconciliationMethod: 'llm-draft' }), 'AI draft');
});

test('a missing confidence is left out, not shown as 0%', () => {
  const f = (x) => x;
  assert.equal(describeDetails({ tier: 'standard', amount: '0.25', outcome: 'resolved', confidence: 0.666 }, f), 'standard · 0.25 USDC · 67% confidence');
  assert.equal(describeDetails({ tier: 'standard', amount: '0.25', outcome: 'resolved', confidence: null }, f), 'standard · 0.25 USDC');
  assert.equal(describeDetails({}, f), '');
});
