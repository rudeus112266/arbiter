import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { signXdr } from './helpers/session.js';

const existing = Keypair.random();
const done = Keypair.random();
let server;
const build = async (address) => postJson(`${server.base}/sponsor/onboard/build`, { address });
const submit = async (xdr) => postJson(`${server.base}/sponsor/onboard/submit`, { xdr });

before(async () => {
  server = await spawnServer({
    SPONSOR_RATE_LIMIT_MAX: '100',
    FAKE_ACCOUNTS: JSON.stringify({ [existing.publicKey()]: { usdc: null }, [done.publicKey()]: { usdc: 0 } }),
  }, { preload: 'chainServer.js' });
});
after(() => server.stop());

test('simultaneous signups: the overtaken one gets 409 retryable and succeeds after rebuilding', async () => {
  const people = [Keypair.random(), Keypair.random()];
  const xdrs = await Promise.all(people.map(async (kp) => signXdr((await (await build(kp.publicKey())).json()).xdr, kp)));
  const replies = await Promise.all(xdrs.map(submit));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const loser = replies.findIndex((r) => r.status === 409);
  const body = await replies[loser].json();
  assert.equal(body.retryable, true);
  assert.equal(typeof body.error, 'string');
  const kp = people[loser];
  const again = await submit(signXdr((await (await build(kp.publicKey())).json()).xdr, kp));
  assert.equal(again.status, 200);
  assert.match((await again.json()).hash, /^[0-9a-f]{64}$/);
});

test('an existing wallet with no trustline can onboard, then reports alreadyOnboarded', async () => {
  const { xdr } = await (await build(existing.publicKey())).json();
  assert.equal((await submit(signXdr(xdr, existing))).status, 200);
  const res = await build(existing.publicKey());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { alreadyOnboarded: true });
});

test('an onboarded wallet: 200 alreadyOnboarded, no transaction to sign', async () => {
  assert.deepEqual(await (await build(done.publicKey())).json(), { alreadyOnboarded: true });
});

test('bad input is a 400', async () => {
  for (const address of [undefined, '', 'nope', 42, { a: 1 }]) assert.equal((await build(address)).status, 400);
  for (const xdr of [undefined, 'garbage', 42]) assert.equal((await submit(xdr)).status, 400);
});
