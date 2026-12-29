import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuestionQueue } from './questionQueue.js';

function make() {
  let t = 0;
  const q = createQuestionQueue({ now: () => t });
  return { q, tick: (ms) => { t += ms; } };
}
const ask = (questionId, expiresInMs) => ({ questionId, question: `q${questionId}`, expiresInMs });

test('a new question never replaces the one on screen', () => {
  const { q } = make();
  q.add(ask('1', 30_000));
  q.add(ask('2', 5_000));
  assert.equal(q.current().questionId, '1');
  assert.equal(q.waitingCount(), 1);
});

test('next is the soonest deadline, each counted from its own arrival', () => {
  const { q, tick } = make();
  q.add(ask('1', 30_000));
  q.add(ask('slow', 25_000));
  tick(5_000);
  q.add(ask('soon', 10_000));
  q.finish('1');
  assert.equal(q.current().questionId, 'soon');
  tick(5_000);
  assert.equal(q.remaining(), 0.5);
});

test('questions that expired while waiting are skipped', () => {
  const { q, tick } = make();
  q.add(ask('1', 30_000));
  q.add(ask('2', 5_000));
  tick(6_000);
  assert.equal(q.waitingCount(), 0);
  q.finish('1');
  assert.equal(q.current(), null);
  assert.equal(q.remaining(), 0);
});

test('repeats are ignored; finishing a waiting one leaves the current alone', () => {
  const { q } = make();
  assert.equal(q.add(ask('1', 9_000)), true);
  assert.equal(q.add(ask('1', 9_000)), false);
  q.add(ask('2', 9_000));
  q.finish('2');
  assert.equal(q.current().questionId, '1');
  assert.equal(q.waitingCount(), 0);
  q.clear();
  assert.equal(q.current(), null);
});
