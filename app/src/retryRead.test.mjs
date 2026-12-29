import test from 'node:test';
import assert from 'node:assert/strict';
import { retryRead } from './retryRead.js';

const sleep = async () => {};
const failing = (times, message) => {
  const read = async () => { read.calls += 1; if (read.calls <= times) throw new Error(message); return 'ok'; };
  read.calls = 0;
  return read;
};

test('an account one server does not know yet is looked up again', async () => {
  const read = failing(2, 'Account not found: GABC');
  assert.equal(await retryRead(read, { sleep }), 'ok');
  assert.equal(read.calls, 3);
});

test('gives up with the original error after the last try', async () => {
  const read = failing(99, 'Failed to fetch');
  await assert.rejects(retryRead(read, { tries: 3, sleep }), /Failed to fetch/);
  assert.equal(read.calls, 3);
});

test('a real refusal is not retried', async () => {
  const read = failing(99, 'HostError: Error(Contract, #13)');
  await assert.rejects(retryRead(read, { sleep }), /#13/);
  assert.equal(read.calls, 1);
});
