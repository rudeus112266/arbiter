import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnServer } from './helpers/spawnServer.js';

let server;
let demo;
before(async () => {
  [server, demo] = await Promise.all([spawnServer(), spawnServer({ DEMO_ONLY: 'true' })]);
});
after(() => Promise.all([server, demo].map((s) => s?.stop())));

test('the landing page and its files are served under /welcome/, in demo-only mode too', async () => {
  for (const { base } of [server, demo]) {
    const page = await fetch(`${base}/welcome/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /<title>Arbiter/);
    assert.equal((await fetch(`${base}/welcome/styles.css`)).status, 200);
    const bare = await fetch(`${base}/welcome`, { redirect: 'manual' });
    assert.deepEqual([bare.status, bare.headers.get('location')], [301, '/welcome/'], 'relative links need the slash');
  }
});

test('nothing outside the two folders is reachable, and dotfiles are ignored', async () => {
  for (const path of ['/welcome/.env', '/.env', '/welcome/..%2fbackend%2f.env', '/welcome/%2e%2e/backend/.env', '/welcome/%2e%2e%2fbackend%2fpackage.json']) {
    const res = await fetch(server.base + path);
    assert.ok([400, 403, 404].includes(res.status), `${path}: ${res.status}`);
    assert.doesNotMatch(await res.text(), /arbiter-backend|SECRET/);
  }
});

test('demo-only still refuses everything that involves money', async () => {
  for (const [method, path] of [['POST', '/oracle'], ['POST', '/sponsor/faucet'], ['GET', '/admin/treasury']]) {
    assert.equal((await fetch(demo.base + path, { method })).status, 503, path);
  }
});
