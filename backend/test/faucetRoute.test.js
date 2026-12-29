import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { login } from './helpers/session.js';

const user = Keypair.random();
const late = Keypair.random();
const stranger = Keypair.random();
const accounts = JSON.stringify(Object.fromEntries([user, late].map((k) => [k.publicKey(), { usdc: 0 }])));
const opts = { preload: 'chainServer.js' };
let on;
let off;
const faucet = (server, body) => postJson(`${server.base}/sponsor/faucet`, body);

before(async () => {
  on = await spawnServer({ FAUCET_ENABLED: 'true', FAUCET_RATE_LIMIT_MAX: '9', FAKE_ACCOUNTS: accounts }, opts);
  off = await spawnServer({ FAKE_ACCOUNTS: accounts }, opts);
});
after(() => Promise.all([on, off].map((s) => s?.stop())));

test('off by default: 503, before looking at anything else', async () => {
  const res = await faucet(off, { address: user.publicKey(), token: await login(off.base, user) });
  assert.equal(res.status, 503);
});

test('needs a valid address and that address\'s own session; pays once; then rate-limits the IP', async () => {
  const address = user.publicKey();
  assert.equal((await faucet(on, {})).status, 400);
  assert.equal((await faucet(on, { address: 'nope', token: null })).status, 400);
  assert.equal((await faucet(on, { address })).status, 401);
  assert.equal((await faucet(on, { address, token: await login(on.base, stranger) })).status, 401);

  const token = await login(on.base, user);
  const [a, b] = await Promise.all([faucet(on, { address, token }), faucet(on, { address, token })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const paid = await (a.status === 200 ? a : b).json();
  assert.deepEqual(Object.keys(paid).sort(), ['amount', 'hash']);
  assert.equal(paid.amount, '5');

  const unready = await faucet(on, { address: stranger.publicKey(), token: await login(on.base, stranger) });
  assert.equal(unready.status, 400);
  assert.match((await unready.json()).error, /onboarding/);

  const statuses = [];
  for (let i = 0; i < 3; i += 1) statuses.push((await faucet(on, { address, token })).status);
  assert.deepEqual(statuses, [409, 409, 429]);
});
