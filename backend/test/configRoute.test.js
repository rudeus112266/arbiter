import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { login, PASSPHRASE } from './helpers/session.js';

const preload = { preload: 'chainServer.js' };
let server;
let demo;
let withKey;
before(async () => {
  server = await spawnServer({ FAUCET_ENABLED: 'true' }, preload);
  demo = await spawnServer({ DEMO_ONLY: 'true' });
  withKey = await spawnServer({ ANCHOR_HOME_DOMAIN: 'anchor.invalid', ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' });
});
after(() => Promise.all([server, demo, withKey].map((s) => s?.stop())));
const config = async (s) => {
  const res = await fetch(`${s.base}/config`);
  assert.equal(res.status, 200);
  return res.json();
};

test('GET /config describes the deployment and nothing secret', async () => {
  const body = await config(server);
  assert.deepEqual(Object.keys(body).sort(), ['anchorEnabled', 'contractId', 'demoOnly', 'faucet', 'instantAvailable', 'network', 'pushEnabled', 'tiers', 'timeoutLedgers', 'usdc']);
  assert.equal(body.network, PASSPHRASE);
  assert.match(body.contractId, /^C/);
  assert.match(body.usdc.issuer, /^G/);
  assert.deepEqual(body.tiers.map((t) => t.key), ['instant', 'standard', 'express', 'priority']);
  assert.deepEqual(body.faucet, { enabled: true, amount: '5' });
  assert.equal(body.demoOnly, false);
  assert.equal(body.instantAvailable, false);
  assert.equal(body.pushEnabled, false);
  assert.equal(body.anchorEnabled, false);
  assert.doesNotMatch(JSON.stringify(body), /"S[A-Z2-7]{55}"/);
});

test('demo-only servers answer /config too, with the faucet off', async () => {
  const body = await config(demo);
  assert.equal(body.demoOnly, true);
  assert.equal(body.faucet.enabled, false);
});

test('without an LLM key, instant is refused on every payment path before any charge', async () => {
  const payer = Keypair.random();
  const token = await login(server.base, payer);
  const instant = { question: 'q', tier: 'instant' };
  for (const [name, body, headers] of [
    ['quote', instant],
    ['quote with an idempotency key', instant, { 'Idempotency-Key': 'k' }],
    ['prepaid balance', { ...instant, payerAddress: payer.publicKey(), token }],
    ['prepaid balance with stray payment headers', { ...instant, payerAddress: payer.publicKey(), token }, { 'X-Question-Id': '1', 'X-Payment-Tx': 'x' }],
    ['tier smuggled as an array', { ...instant, tier: ['instant'] }],
  ]) {
    const res = await postJson(`${server.base}/oracle`, body, headers);
    assert.equal(res.status, 503, name);
    assert.match((await res.json()).error, /instant tier is not available/, name);
  }
  assert.equal((await postJson(`${server.base}/oracle`, { question: 'q', tier: 'standard' })).status, 402);
});

test('someone who already paid is not turned away', async () => {
  const res = await postJson(`${server.base}/oracle`, { question: 'q', tier: 'instant' }, { 'X-Question-Id': '1', 'X-Payment-Tx': 'x' });
  assert.equal(res.status, 400); // reached payment verification: unknown question
  assert.match((await res.json()).reason, /unknown or expired/);
});

test('optional features show up once they are configured', async () => {
  assert.equal((await config(withKey)).anchorEnabled, true);
  assert.equal((await config(withKey)).instantAvailable, true);
  assert.equal((await postJson(`${withKey.base}/oracle`, { question: 'q', tier: 'instant' })).status, 402);
});
