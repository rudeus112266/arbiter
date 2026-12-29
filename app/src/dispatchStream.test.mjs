import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDispatchStream, parseEvent } from './dispatchStream.js';

const enc = new TextEncoder();
const HELLO = 'event: connected\ndata: {}\n\n';
const question = (id) => `event: question\ndata: {"questionId":"${id}"}\n\n`;

/** A response that sends `chunks`, then ends unless `hold`. */
const sse = (chunks, { hold = false } = {}) => new Response(new ReadableStream({
  start(c) {
    for (const x of chunks) c.enqueue(enc.encode(x));
    if (!hold) c.close();
  },
}));
const status = (code, body = {}) => new Response(JSON.stringify(body), { status: code });

/** Plays `responses` in order, then resolves once `until(log)` is true. */
function play(responses, { until, ...opts }) {
  return new Promise((resolve, reject) => {
    const log = [];
    const opens = [];
    let i = 0;
    const timer = setTimeout(() => reject(new Error(`stuck at ${JSON.stringify(log)}`)), 2_000);
    const push = (x) => {
      log.push(x);
      if (until(log)) { clearTimeout(timer); queueMicrotask(() => { stream.stop(); resolve({ log, opens }); }); }
    };
    const stream = createDispatchStream({
      openStream: async (signal, info) => { opens.push(info.first); const r = responses[i]; i += 1; return r(); },
      onEvent: (event, data) => push(`${event}:${data.questionId}`),
      onState: (s, reason, detail) => push([s, reason, detail?.message ?? detail].filter(Boolean).join(':')),
      backoff: [1, 2, 3],
      ...opts,
    });
    stream.start();
  });
}
const has = (x) => (log) => log.includes(x);

test('delivers questions, including one split across chunks and after keep-alives', async () => {
  const { log } = await play([() => sse([HELLO, ': keep-alive\n\n', question(1).slice(0, 20), question(1).slice(20), question(2)], { hold: true })], { until: has('question:2') });
  assert.deepEqual(log.slice(0, 4), ['connecting', 'online', 'question:1', 'question:2']);
});

test('reconnects after a drop, a network error, a 502 and a 429', async () => {
  const { log, opens } = await play([
    () => sse([HELLO]),
    () => { throw new TypeError('Failed to fetch'); },
    () => status(502),
    () => status(429),
    () => sse([HELLO, question(9)], { hold: true }),
  ], { until: has('question:9') });
  assert.equal(log.filter((x) => x === 'reconnecting').length, 4);
  assert.deepEqual(opens, [true, false, false, false, false]);
});

test('a connection that goes silent is replaced', async () => {
  const { log } = await play([() => sse([HELLO], { hold: true }), () => sse([HELLO, question(3)], { hold: true })], { until: has('question:3'), idleMs: 20 });
  assert.deepEqual(log.slice(0, 5), ['connecting', 'online', 'reconnecting', 'online', 'question:3']);
});

test('stops when the login cannot be renewed without the user', async () => {
  const a = await play([() => sse([HELLO]), () => null], { until: has('stopped:login') });
  assert.equal(a.log.at(-1), 'stopped:login');
  await play([() => status(401)], { until: has('stopped:login') });
});

test('a refusal or a declined first login is reported, not retried', async () => {
  const a = await play([() => status(400, { error: 'bad worker' })], { until: has('stopped:refused:bad worker') });
  assert.equal(a.opens.length, 1);
  const b = await play([() => { throw new Error('declined'); }], { until: has('stopped:refused:declined') });
  assert.equal(b.opens.length, 1);
});

test('stop() ends it for good and aborts the request', async () => {
  let signal;
  const states = [];
  const s = createDispatchStream({ openStream: async (sig) => { signal = sig; return sse([HELLO], { hold: true }); }, onEvent() {}, onState: (...a) => states.push(a.filter(Boolean).join(':')), backoff: [1] });
  s.start();
  s.start(); // a second click must not open a second feed
  await new Promise((r) => setTimeout(r, 10));
  s.stop();
  s.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(signal.aborted, true);
  assert.deepEqual(states, ['connecting', 'online', 'stopped:offline']);
});

test('backoff grows for connections that drop at once, and nudge skips the wait', async () => {
  let opens = 0;
  const s = createDispatchStream({ openStream: async () => { opens += 1; return sse([HELLO]); }, onEvent() {}, onState() {}, backoff: [5, 60_000] });
  s.start();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(opens, 2);
  s.nudge();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(opens, 3);
  s.stop();
});

test('parseEvent ignores comments and bad JSON', () => {
  assert.equal(parseEvent(': keep-alive'), null);
  assert.equal(parseEvent('event: question\ndata: {oops'), null);
  assert.deepEqual(parseEvent('event: question\ndata: {"a":1}'), { event: 'question', data: { a: 1 } });
});
