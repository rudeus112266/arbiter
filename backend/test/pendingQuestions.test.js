import test from 'node:test';
import assert from 'node:assert/strict';
import { nextQuestionId } from '../src/pendingQuestions.js';

test('nextQuestionId returns unique values within a process', async () => {
  const ids = await Promise.all(Array.from({ length: 20 }, () => nextQuestionId()));
  const unique = new Set(ids.map((id) => id.toString()));
  assert.equal(unique.size, ids.length, 'all ids must be unique');
});

test("nextQuestionId values fit within u64 range (the contract's question_id type)", async () => {
  const id = await nextQuestionId();
  assert.ok(id >= 0n);
  assert.ok(id <= 2n ** 64n - 1n);
});

test('one id says nothing about the next: no shared prefix, no sequence', async () => {
  const ids = await Promise.all(Array.from({ length: 200 }, () => nextQuestionId()));
  assert.ok(new Set(ids.map((id) => id >> 32n)).size > 190, 'high halves differ');
  const steps = ids.slice(1).map((id, i) => id - ids[i]);
  assert.ok(new Set(steps).size > 190, 'no regular step between ids');
});
