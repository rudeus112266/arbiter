import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { online, quoteAndPay, until, chainCount } from './helpers/workerClient.js';

let server;
before(async () => {
  server = await spawnServer({ PUSH_RATE_LIMIT_MAX: '100', WORKER_RATE_LIMIT_MAX_CONNECTIONS: '20' }, { preload: 'chainServer.js' });
});
after(() => server.stop());

const settled = (id) => until(async () => {
  const job = await (await fetch(`${server.base}/oracle/${id}`)).json();
  return job.status === 'settled' && job;
});

test('paying starts the work once, whether or not the browser also reports it', async () => {
  const workers = await Promise.all([online(server), online(server), online(server)]);
  const q = await quoteAndPay(server);
  // The browser's own report, twice, racing the server's.
  const replies = await Promise.all([1, 2].map(() => postJson(`${server.base}/oracle`, { question: 'x' }, q.headers)));
  assert.deepEqual(replies.map((r) => r.status), [202, 202]);
  await until(() => workers.every((w) => w.seen.length > 0));
  await new Promise((r) => setTimeout(r, 200));
  for (const w of workers) assert.deepEqual(w.seen, [q.questionId]);
  for (const w of workers) w.stop();
});

test('a browser that vanishes after paying still gets its question answered and settled once', async () => {
  const workers = await Promise.all([online(server, 'four'), online(server, 'four'), online(server, 'four')]);
  const q = await quoteAndPay(server);
  const job = await settled(q.questionId);
  assert.equal(job.outcome, 'resolved');
  assert.equal(job.answer, 'four');
  assert.equal(chainCount(server, 'resolve'), 1);

  // ...and coming back after it is all over is a 202, not "payment not found".
  const late = await postJson(`${server.base}/oracle`, { question: 'x' }, q.headers);
  assert.equal(late.status, 202);
  assert.equal((await late.json()).jobId, q.questionId);
  assert.equal(chainCount(server, 'resolve'), 1);
  for (const w of workers) w.stop();
});

test('a payment that is refused starts nothing', async () => {
  const res = await postJson(`${server.base}/sponsor/pay`, { xdr: 'garbage', payerAddress: Keypair.random().publicKey(), questionId: '1' });
  assert.equal(res.status, 400);
});
