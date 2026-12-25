import test from 'node:test';
import assert from 'node:assert/strict';
import { askSandbox } from './sandboxAsk.js';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
function fakeFetch(responses) {
  const calls = [];
  return { calls, fn: async (url, init) => { calls.push([url, init?.method || 'GET']); return responses.shift(); } };
}
const noSleep = async () => {};

test('posts the question, polls until settled, returns the answer', async () => {
  const f = fakeFetch([json(202, { statusUrl: '/oracle/job-1' }), json(200, { status: 'collecting' }), json(200, { status: 'settled', outcome: 'resolved', answer: 'Paris', confidence: 0.9 })]);
  const progress = [];
  const r = await askSandbox('  Capital of France?  ', { base: 'https://x', fetchFn: f.fn, sleepFn: noSleep, onProgress: (m) => progress.push(m) });
  assert.deepEqual(r, { outcome: 'resolved', answer: 'Paris', confidence: 0.9, reason: null });
  assert.deepEqual(f.calls, [['https://x/oracle/sandbox', 'POST'], ['https://x/oracle/job-1', 'GET'], ['https://x/oracle/job-1', 'GET']]);
  assert.equal(progress.length, 1);
});

test('empty question is refused before any request', async () => {
  const f = fakeFetch([]);
  await assert.rejects(() => askSandbox('   ', { fetchFn: f.fn }), /type a question/);
  assert.equal(f.calls.length, 0);
});

test('API error message is surfaced', async () => {
  const f = fakeFetch([json(429, { error: 'too many requests' })]);
  await assert.rejects(() => askSandbox('q', { fetchFn: f.fn }), /too many requests/);
});

test('a statusUrl that is not an /oracle/ path is refused (no open redirect of polling)', async () => {
  const f = fakeFetch([json(202, { statusUrl: 'https://evil.example/x' })]);
  await assert.rejects(() => askSandbox('q', { fetchFn: f.fn }), /unexpected response/);
});

test('gives up after maxPolls', async () => {
  const f = fakeFetch([json(202, { statusUrl: '/oracle/j' }), json(200, { status: 'collecting' }), json(200, { status: 'collecting' })]);
  await assert.rejects(() => askSandbox('q', { fetchFn: f.fn, sleepFn: noSleep, maxPolls: 2 }), /timed out/);
});

test('refunded outcome carries the reason', async () => {
  const f = fakeFetch([json(202, { statusUrl: '/oracle/j' }), json(200, { status: 'settled', outcome: 'refunded', reason: 'no quorum' })]);
  assert.deepEqual(await askSandbox('q', { fetchFn: f.fn, sleepFn: noSleep }), { outcome: 'refunded', answer: null, confidence: null, reason: 'no quorum' });
});
