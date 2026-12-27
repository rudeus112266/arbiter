import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { registerWorker, unregisterWorker, resendOpenQuestions, dispatchAndCollect, submitAnswer, onlineWorkerCount } from '../src/dispatch.js';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { login } from './helpers/session.js';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
function connection() {
  const questions = [];
  return {
    questions,
    write(chunk) {
      const match = /^event: question\ndata: (.*)\n/.exec(chunk);
      if (match) questions.push(JSON.parse(match[1]));
      return true;
    },
  };
}

describe('dispatch registry', () => {
  test('the old connection closing late does not remove the new one', () => {
    const [old, fresh] = [connection(), connection()];
    registerWorker('r1', old);
    registerWorker('r1', fresh);
    unregisterWorker('r1', old);
    assert.equal(onlineWorkerCount(), 1);
    unregisterWorker('r1', fresh);
    assert.equal(onlineWorkerCount(), 0);
  });

  test('reconnecting mid-question re-sends it with the time that is left', async () => {
    const [old, fresh] = [connection(), connection()];
    registerWorker('r2', old);
    const done = dispatchAndCollect('rq-1', 'Still there?', { quorumSize: 1, timeoutMs: 2000 });
    await tick(60);
    registerWorker('r2', fresh);
    resendOpenQuestions('r2');
    assert.equal(old.questions.length, 1);
    assert.equal(fresh.questions.length, 1);
    const [again] = fresh.questions;
    assert.deepEqual([again.questionId, again.question, again.quorumSize], ['rq-1', 'Still there?', 1]);
    assert.ok(again.expiresInMs <= 1945 && again.expiresInMs > 0, String(again.expiresInMs));
    assert.equal(submitAnswer('rq-1', 'r2', 'yes'), true);
    assert.equal((await done).length, 1);
    unregisterWorker('r2');
  });

  test('nothing is re-sent once answered, once closed, or to someone who was never asked', async () => {
    const asked = connection();
    registerWorker('r3', asked);
    const done = dispatchAndCollect('rq-2', 'Q', { quorumSize: 2, timeoutMs: 150 });
    await tick();
    const [late, repeat] = [connection(), connection()];
    registerWorker('r4', late);
    resendOpenQuestions('r4');
    submitAnswer('rq-2', 'r3', 'a');
    registerWorker('r3', repeat);
    resendOpenQuestions('r3');
    assert.equal(submitAnswer('rq-2', 'r4', 'b'), false, 'uninvited workers still cannot answer');
    await done;
    resendOpenQuestions('r3');
    assert.deepEqual([late.questions.length, repeat.questions.length], [0, 0]);
    unregisterWorker('r3');
    unregisterWorker('r4');
  });

  test('a dead socket neither throws nor stops the others, and its worker can come back', async () => {
    const throwing = { write() { throw new Error('EPIPE'); } };
    const alive = connection();
    registerWorker('dead-1', throwing);
    registerWorker('dead-2', { destroyed: true, write: () => assert.fail('must not write to a destroyed socket') });
    registerWorker('alive', alive);
    const done = dispatchAndCollect('rq-3', 'Q', { quorumSize: 2, timeoutMs: 1000 });
    await tick();
    assert.equal(alive.questions.length, 1);
    assert.equal(onlineWorkerCount(), 1);
    const back = connection();
    registerWorker('dead-1', back);
    resendOpenQuestions('dead-1');
    assert.equal(back.questions.length, 1);
    submitAnswer('rq-3', 'dead-1', 'x');
    submitAnswer('rq-3', 'alive', 'x');
    assert.equal((await done).length, 2);
    unregisterWorker('dead-1');
    unregisterWorker('alive');
  });
});

describe('over HTTP', () => {
  let server;
  before(async () => {
    server = await spawnServer({ WORKER_RATE_LIMIT_MAX_CONNECTIONS: '50' });
  });
  after(() => server.stop());
  const count = async () => (await (await fetch(`${server.base}/health`)).json()).onlineWorkers;
  async function until(n) {
    for (let i = 0; i < 200; i += 1) {
      if ((await count()) === n) return;
      await tick(10);
    }
    assert.equal(await count(), n);
  }

  test('a worker stays online when their first connection closes after the second opened', async () => {
    const kp = Keypair.random();
    const token = await login(server.base, kp, 'workers');
    const open = async () => {
      const ctl = new AbortController();
      const res = await fetch(`${server.base}/app/events?${new URLSearchParams({ worker: kp.publicKey(), token })}`, { signal: ctl.signal });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      assert.match(Buffer.from((await reader.read()).value).toString(), /^event: connected/);
      reader.closed.catch(() => {});
      return () => ctl.abort();
    };
    const closeFirst = await open();
    const closeSecond = await open();
    closeFirst();
    await tick(150);
    assert.equal(await count(), 1);
    closeSecond();
    await until(0);
    assert.equal((await postJson(`${server.base}/oracle/sandbox`, { question: 'still up?' })).status, 202);
  });
});
