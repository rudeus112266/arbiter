import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDemoRoute } from '../src/demoOnly.js';
import { parseDemoOnly } from '../src/config.js';

const children = [];
after(() => children.forEach((c) => c.kill()));

let nextPort = 4700 + Math.floor(Math.random() * 200);
async function startServer(env) {
  const port = nextPort++;
  const child = spawn('node', ['src/server.js'], {
    cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
    env: { ...process.env, TRUST_PROXY: '', REDIS_URL: '', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(child);
  await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; if (buf.includes('listening on')) resolve(); });
    child.on('exit', (code) => reject(new Error(`server exited early with code ${code}`)));
  });
  return `http://127.0.0.1:${port}`;
}

const ask = (base, ip) => fetch(`${base}/oracle/sandbox`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
  body: JSON.stringify({ question: 'q' }),
});

test('demo mode allows only the sandbox routes', () => {
  for (const [m, p] of [['GET', '/health'], ['HEAD', '/health'], ['GET', '/stats'], ['GET', '/config'], ['POST', '/oracle/sandbox'], ['GET', '/oracle/123']]) {
    assert.equal(isDemoRoute(m, p), true, `${m} ${p}`);
  }
  for (const [m, p] of [['POST', '/oracle'], ['POST', '/oracle/'], ['POST', '/config'], ['POST', '/sponsor/pay'], ['POST', '/workers/x/session'],
    ['GET', '/admin/treasury'], ['POST', '/billing/webhook'], ['POST', '/oracle/123'], ['GET', '/oracle/sandbox'], ['HEAD', '/admin/treasury']]) {
    assert.equal(isDemoRoute(m, p), false, `${m} ${p}`);
  }
});

test('DEMO_ONLY accepts common spellings and refuses typos instead of starting the payment server', () => {
  for (const v of ['true', 'TRUE', ' true ', '1']) assert.equal(parseDemoOnly(v), true, v);
  for (const v of [undefined, '', 'false', '0']) assert.equal(parseDemoOnly(v), false, String(v));
  for (const v of ['yes', 'ture', 'on']) assert.throws(() => parseDemoOnly(v), /DEMO_ONLY must be/);
});

test('over HTTP: paid route is closed, sandbox works, and visitors behind the proxy get separate limits', async () => {
  const base = await startServer({ DEMO_ONLY: '1', SANDBOX_RATE_LIMIT_MAX: '1' });
  const paid = await fetch(`${base}/oracle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"question":"q"}' });
  assert.equal(paid.status, 503);
  assert.equal((await fetch(`${base}/health`, { method: 'HEAD' })).status, 200);

  const res = await ask(base, '1.1.1.1');
  assert.equal(res.status, 202);
  const { statusUrl } = await res.json();
  let job;
  for (let i = 0; i < 50 && job?.status !== 'settled'; i += 1) {
    job = await (await fetch(`${base}${statusUrl}`)).json();
    if (job.status !== 'settled') await new Promise((r) => { setTimeout(r, 100); });
  }
  assert.equal(job.status, 'settled');
  assert.equal((await ask(base, '1.1.1.1')).status, 429);
  assert.equal((await ask(base, '2.2.2.2')).status, 202);
});

test('an explicit TRUST_PROXY=0 is honoured in demo mode, so spoofed IPs do not dodge the limit', async () => {
  const base = await startServer({ DEMO_ONLY: 'true', TRUST_PROXY: '0', SANDBOX_RATE_LIMIT_MAX: '1' });
  assert.equal((await ask(base, '1.1.1.1')).status, 202);
  assert.equal((await ask(base, '2.2.2.2')).status, 429);
});
