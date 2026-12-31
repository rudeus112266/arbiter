import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccount, usdcAsset, formatUsdc } from './account.js';
import { createServerConfig } from './serverConfig.js';

const ISSUER = 'GREAL';
const json = (status, body) => new Response(JSON.stringify(body), { status });

/** routes: {'/path': handler | [handler per call]}; the last one repeats. */
function make(routes) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    const path = Object.keys(routes).find((p) => url.includes(p));
    calls.push(path);
    const r = routes[path];
    const h = Array.isArray(r) ? r[Math.min(calls.filter((c) => c === path).length - 1, r.length - 1)] : r;
    return h(opts);
  };
  let signed = 0;
  const session = {
    getAddress: () => 'GME',
    signTransaction: async (xdr) => { signed += 1; return { signedTxXdr: `signed:${xdr}` }; },
    withSession: (send) => send('tok'),
  };
  const account = createAccount({ session, asset: { code: 'USDC', issuer: ISSUER }, fetchFn, sleep: async () => {} });
  return { account, session, calls, signed: () => signed };
}
const holding = (...lines) => () => json(200, { balances: lines.map(([asset_code, asset_issuer, balance]) => ({ asset_code, asset_issuer, balance })) });
const missing = () => json(404, {});
const built = () => json(200, { xdr: 'X' });
const busy = () => json(409, { error: 'sequence moved', retryable: true });
const drop = () => { throw new TypeError('Failed to fetch'); };

test('only USDC from the right issuer counts', async () => {
  assert.deepEqual(await make({ '/accounts/': holding(['USDC', 'GFAKE', '999']) }).account.load('GME'), { ready: false, balance: '0' });
  assert.deepEqual(await make({ '/accounts/': holding(['USDC', 'GFAKE', '999'], ['USDC', ISSUER, '5.5']) }).account.load('GME'), { ready: true, balance: '5.5' });
  assert.deepEqual(await make({ '/accounts/': missing }).account.load('GME'), { ready: false, balance: '0' });
  await assert.rejects(make({ '/accounts/': () => json(500, {}) }).account.load('GME'), /did not answer \(500\)/);
});

test('issuer comes from the server, then the build', () => {
  assert.deepEqual(usdcAsset({ usdc: { code: 'USDC', issuer: 'S' } }, { VITE_USDC_ASSET_ISSUER: 'B' }), { code: 'USDC', issuer: 'S' });
  assert.deepEqual(usdcAsset({}, { VITE_USDC_ASSET_ISSUER: 'B' }), { code: 'USDC', issuer: 'B' });
});

test('setup signs once and submits what was signed', async () => {
  let sent;
  const m = make({ '/build': built, '/submit': (o) => { sent = JSON.parse(o.body); return json(200, { hash: 'h' }); } });
  await m.account.setUp();
  assert.deepEqual(sent, { xdr: 'signed:X' });
  assert.equal(m.signed(), 1);
});

test('an account that is already set up asks for no signature', async () => {
  const m = make({ '/build': () => json(200, { alreadyOnboarded: true }) });
  await m.account.setUp();
  assert.equal(m.signed(), 0);
});

test('a retryable 409 is rebuilt and re-signed, at most 3 times', async () => {
  const m = make({ '/build': built, '/submit': [busy, busy, () => json(200, {})] });
  await m.account.setUp();
  assert.equal(m.signed(), 3);

  const never = make({ '/build': built, '/submit': busy });
  await assert.rejects(never.account.setUp(), /sequence moved/);
  assert.equal(never.signed(), 4);
});

test('a definite rejection is not retried or polled', async () => {
  const m = make({ '/build': built, '/submit': () => json(400, { error: 'expired' }), '/accounts/': missing });
  await assert.rejects(m.account.setUp(), /expired/);
  assert.deepEqual(m.calls, ['/build', '/submit']);
});

test('a lost reply is checked on-chain before reporting failure', async () => {
  const landed = make({ '/build': built, '/submit': drop, '/accounts/': [missing, holding(['USDC', ISSUER, '0'])] });
  await landed.account.setUp();
  const lost = make({ '/build': built, '/submit': () => new Response('<html>', { status: 502 }), '/accounts/': missing });
  await assert.rejects(lost.account.setUp(), /not accepted \(502\)/);
  assert.equal(lost.signed(), 1);
});

test('a declined signature is passed through and nothing is submitted', async () => {
  const m = make({ '/build': built });
  m.session.signTransaction = async () => { throw { code: -4, message: 'no' }; };
  await assert.rejects(m.account.setUp(), { code: -4 });
  assert.deepEqual(m.calls, ['/build']);
});

test('faucet: paid, already claimed, refused', async () => {
  let sent;
  const m = make({ '/faucet': [(o) => { sent = JSON.parse(o.body); return json(200, { hash: 'h', amount: '10' }); }, () => json(409, { error: 'x' }), () => json(429, { error: 'slow down' })] });
  assert.deepEqual(await m.account.claimTestUsdc(), { amount: '10' });
  assert.deepEqual(sent, { address: 'GME', token: 'tok' });
  assert.deepEqual(await m.account.claimTestUsdc(), { alreadyClaimed: true });
  await assert.rejects(m.account.claimTestUsdc(), /slow down/);
});

test('faucet: a payment still being confirmed is waited for', async () => {
  const m = make({
    '/faucet': () => json(202, { hash: 'h', amount: '10', pending: true }),
    '/accounts/': [holding(['USDC', ISSUER, '1']), drop, holding(['USDC', ISSUER, '11'])],
  });
  assert.deepEqual(await m.account.claimTestUsdc(), { amount: '10', pending: true });
  assert.equal(await m.account.waitForFunds('GME', '1'), true);
  assert.equal(m.calls.filter((c) => c === '/accounts/').length, 3);
  const never = make({ '/accounts/': holding(['USDC', ISSUER, '1']) });
  assert.equal(await never.account.waitForFunds('GME', '1'), false);
});

test('formatUsdc', () => {
  assert.equal(formatUsdc('12.5000000'), '12.50');
  assert.equal(formatUsdc('0.0000001'), '0.0000001');
  assert.equal(formatUsdc('100.0000000'), '100.00');
  assert.equal(formatUsdc('7'), '7.00');
  assert.equal(formatUsdc(undefined), '0.00');
});

test('server state: current, older, demo, gone', async () => {
  const state = (routes) => createServerConfig({
    fetchFn: async (url) => { const h = routes[url]; if (!h) throw new TypeError('Failed to fetch'); return h(); },
  });
  const health = () => json(200, { ok: true });
  assert.deepEqual(await state({ '/config': () => json(200, { contractId: 'C' }) }).check(), { state: 'ok', config: { contractId: 'C' } });
  assert.deepEqual(await state({ '/config': () => json(404, { error: 'not found' }), '/health': health }).check(), { state: 'ok', config: {} });
  assert.equal((await state({ '/config': () => json(200, { demoOnly: true }) }).check()).state, 'demo');
  assert.equal((await state({ '/config': () => json(503, { error: 'demo only: no payments' }) }).check()).state, 'demo');
  assert.equal((await state({}).check()).state, 'down');
  const html = () => new Response('<!doctype html>', { status: 200 });
  assert.equal((await state({ '/config': html, '/health': html }).check()).state, 'down', 'static host with no backend');
  assert.equal((await state({ '/config': () => json(404, { message: 'Application not found' }), '/health': () => json(404, {}) }).check()).state, 'down');
});

test('a working config is cached; an outage is retried', async () => {
  let up = false;
  let calls = 0;
  const c = createServerConfig({ fetchFn: async () => { calls += 1; if (!up) throw new TypeError('Failed to fetch'); return json(200, { a: 1 }); } });
  assert.equal((await c.check()).state, 'down');
  up = true;
  assert.deepEqual(await c.loadConfig(), { a: 1 });
  await c.loadConfig();
  assert.equal(calls, 2);
});

test('a lost or slow reply about the account is asked for again', async () => {
  const slow = () => { throw new DOMException('signal timed out', 'TimeoutError'); };
  const { account, calls } = make({ '/accounts/': [drop, slow, holding(['USDC', ISSUER, '3'])] });
  assert.deepEqual(await account.load('GME'), { ready: true, balance: '3' });
  assert.equal(calls.length, 3);
  await assert.rejects(make({ '/accounts/': drop }).account.load('GME'), /Failed to fetch/);
});
