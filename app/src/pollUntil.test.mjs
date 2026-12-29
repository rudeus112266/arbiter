import test from 'node:test';
import assert from 'node:assert/strict';
import { pollUntil } from './pollUntil.js';

const noSleep = async () => {};

test('true on the first try does not sleep', async () => {
  let slept = 0;
  assert.equal(await pollUntil(async () => true, { sleep: async () => { slept += 1; } }), true);
  assert.equal(slept, 0);
});

test('becomes true on a later try (the tx landed after our timeout)', async () => {
  let n = 0;
  assert.equal(await pollUntil(async () => ++n === 3, { tries: 4, sleep: noSleep }), true);
  assert.equal(n, 3);
});

test('errors count as not-yet and never escape', async () => {
  let n = 0;
  const check = async () => { n += 1; if (n < 2) throw new Error('horizon 503'); return true; };
  assert.equal(await pollUntil(check, { sleep: noSleep }), true);
});

test('gives up after `tries` and returns false', async () => {
  let n = 0;
  assert.equal(await pollUntil(async () => { n += 1; return false; }, { tries: 3, sleep: noSleep }), false);
  assert.equal(n, 3);
});
