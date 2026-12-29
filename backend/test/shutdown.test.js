import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { online, quoteAndPay, until, chainCount } from './helpers/workerClient.js';

const start = (env) => spawnServer({ PUSH_RATE_LIMIT_MAX: '100', WORKER_RATE_LIMIT_MAX_CONNECTIONS: '20', ...env }, { preload: 'chainServer.js' });

test('SIGTERM refunds an unanswered question, hangs up on workers and exits 0', async () => {
  const server = await start();
  try {
    const worker = await online(server);
    await quoteAndPay(server);
    await until(() => worker.seen.length === 1);
    const t0 = Date.now();
    server.child.kill('SIGTERM');
    assert.equal(await worker.ended, 'ended', 'the stream is closed cleanly');
    assert.deepEqual(await server.exited, { code: 0, signal: null });
    assert.ok(Date.now() - t0 < 10_000, 'did not wait out the 45 s answer window');
    assert.equal(chainCount(server, 'refund'), 1);
    assert.match(server.output, /shutdown complete/);
  } finally {
    await server.stop();
  }
});

test('answers already in are paid out: two of three agreed', async () => {
  const server = await start();
  try {
    const workers = [await online(server, 'four'), await online(server, 'four'), await online(server)];
    await quoteAndPay(server);
    await until(() => workers.every((w) => w.seen.length === 1));
    await new Promise((r) => setTimeout(r, 100)); // let both answers arrive
    server.child.kill('SIGTERM');
    assert.equal((await server.exited).code, 0);
    assert.deepEqual([chainCount(server, 'resolve'), chainCount(server, 'refund')], [1, 0]);
  } finally {
    await server.stop();
  }
});

test('an idle server stops at once even with keep-alive connections open', async () => {
  const server = await start();
  await (await fetch(`${server.base}/health`)).json(); // leaves a pooled connection
  const t0 = Date.now();
  server.child.kill('SIGTERM');
  assert.equal((await server.exited).code, 0);
  assert.ok(Date.now() - t0 < 2_000);
});

test('the wait is bounded: work that never finishes ends in exit 1 and a loud log line', async () => {
  // Every settlement attempt times out and the re-checks are slow.
  const server = await start({ SHUTDOWN_GRACE_MS: '300', FAKE_RECHECK_MS: '60000', FAKE_BEHAVE: '{"refund":["drop","drop"]}' });
  try {
    await quoteAndPay(server);
    await until(() => server.output.includes('CHAIN submit'));
    await new Promise((r) => setTimeout(r, 100));
    server.child.kill('SIGTERM');
    assert.equal((await server.exited).code, 1);
    assert.match(server.output, /shutdown timed out with work unfinished/);
  } finally {
    await server.stop();
  }
});

test('production refuses to start without SESSION_SECRET, but a demo does not need it', async () => {
  const production = { NODE_ENV: 'production', SESSION_SECRET: '' };
  await assert.rejects(() => spawnServer(production), (err) => err.code === 1 && /refusing to start: SESSION_SECRET is not set/.test(err.output));
  for (const env of [{ ...production, DEMO_ONLY: 'true' }, { ...production, SESSION_SECRET: 'x'.repeat(64) }]) {
    const server = await spawnServer(env);
    assert.equal((await postJson(`${server.base}/oracle/sandbox`, { question: 'q' })).status, 202);
    await server.stop();
  }
});
