import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnServer, postJson } from './helpers/spawnServer.js';

let server;
let proxied;
before(async () => {
  [server, proxied] = await Promise.all([
    spawnServer({ HORIZON_URL: 'https://horizon.example/some/path', SOROBAN_RPC_URL: 'https://rpc.example:8443' }),
    spawnServer({ TRUST_PROXY: '1', ANCHOR_HOME_DOMAIN: 'anchor.invalid' }),
  ]);
});
after(() => Promise.all([server, proxied].map((s) => s?.stop())));

const directives = (res) => Object.fromEntries(res.headers.get('content-security-policy').split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));

test('every kind of response carries the headers: page, API, 404, bad JSON, preflight', async () => {
  const replies = await Promise.all([
    fetch(`${server.base}/welcome/`),
    fetch(`${server.base}/config`),
    fetch(`${server.base}/nope`),
    fetch(`${server.base}/oracle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }),
    fetch(`${server.base}/oracle`, { method: 'OPTIONS' }),
  ]);
  for (const res of replies) {
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/, res.url);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(res.headers.get('x-powered-by'), null);
  }
});

test('scripts and styles only from our own origin; connections only to the configured network', async () => {
  const csp = directives(await fetch(`${server.base}/welcome/`));
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['style-src'], ["'self'"]);
  assert.deepEqual(csp['connect-src'], ["'self'", 'https://horizon.example', 'https://rpc.example:8443', 'https://h4n.app']);
  assert.deepEqual(csp['frame-src'], ['https://hot-labs.org']);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  const { 'style-src-attr': attr, ...rest } = csp;
  assert.deepEqual(attr, ["'unsafe-inline'"]); // the wallet picker; attributes only
  assert.doesNotMatch(JSON.stringify(rest), /unsafe|\*/);
});

test('a configured anchor is reachable from the page', async () => {
  assert.ok(directives(await fetch(`${proxied.base}/config`))['connect-src'].includes('https://anchor.invalid'));
});

test('HSTS only on https, and a client cannot fake that without a trusted proxy', async () => {
  const https = { headers: { 'X-Forwarded-Proto': 'https' } };
  assert.equal((await fetch(`${proxied.base}/health`, https)).headers.get('strict-transport-security'), 'max-age=15552000');
  assert.equal((await fetch(`${proxied.base}/health`)).headers.get('strict-transport-security'), null);
  assert.equal((await fetch(`${server.base}/health`, https)).headers.get('strict-transport-security'), null);
});

test('CORS still works alongside the headers', async () => {
  const res = await postJson(`${server.base}/oracle/sandbox`, { question: 'q' }, { Origin: 'https://elsewhere.example' });
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
