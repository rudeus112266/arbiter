import './helpers/chainEnv.js';
import './helpers/faucetEnv.js';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { chain } from './helpers/fakeChain.js';
import { claimFaucet, faucetAllowed, isFaucetEnabled, FaucetError } from '../src/faucet.js';
import { refundQuestion, getServer } from '../src/stellarClient.js';
import { parseFaucetAmount } from '../src/config.js';
import { store } from '../src/store.js';

beforeEach(() => chain.reset());

function onboarded() {
  const address = Keypair.random().publicKey();
  chain.accounts.set(address, { usdc: 0 });
  return address;
}
const refusedWith = (status) => (err) => err instanceof FaucetError && err.status === status;

test('the faucet cannot be on unless it is asked for, on testnet, for an asset our own key issues', () => {
  const G = Keypair.random().publicKey();
  const other = Keypair.random().publicKey();
  const ok = { enabled: true, networkPassphrase: Networks.TESTNET, issuer: G, platformAddress: G, signerAddress: G };
  assert.equal(faucetAllowed(ok), true);
  for (const change of [
    { enabled: false }, { enabled: 'true' }, { enabled: undefined },
    { networkPassphrase: Networks.PUBLIC }, { networkPassphrase: `${Networks.TESTNET} ` }, { networkPassphrase: '' },
    { issuer: other }, { platformAddress: other }, { signerAddress: other }, { signerAddress: null },
    { issuer: '', platformAddress: '', signerAddress: '' },
  ]) {
    assert.equal(faucetAllowed({ ...ok, ...change }), false, JSON.stringify(change));
  }
  assert.equal(isFaucetEnabled(), true);
});

test('the amount must be a plain, positive, bounded number', () => {
  assert.equal(parseFaucetAmount(undefined), 50_000_000n);
  assert.equal(parseFaucetAmount('0.5'), 5_000_000n);
  assert.equal(parseFaucetAmount('1000'), 10_000_000_000n);
  for (const bad of ['0', '0.0', '-5', '1001', '1e3', 'five', '1.12345678', 'NaN']) assert.throws(() => parseFaucetAmount(bad), /FAUCET_AMOUNT_USDC/, bad);
});

test('pays once per address, forever', async () => {
  const address = onboarded();
  const result = await claimFaucet(address);
  assert.match(result.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual({ ...result, hash: 0 }, { hash: 0, amount: '5' });
  assert.equal(chain.accounts.get(address).usdc, 5);
  await assert.rejects(() => claimFaucet(address), refusedWith(409));
  assert.equal(chain.count('payment'), 1);
});

test('ten simultaneous claims pay once', async () => {
  const address = onboarded();
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => claimFaucet(address)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(results.filter((r) => r.status === 'rejected').every((r) => refusedWith(409)(r.reason)));
  assert.equal(chain.accounts.get(address).usdc, 5);
});

test('a wallet that cannot hold test USDC yet is told so, and can claim after onboarding', async () => {
  const address = Keypair.random().publicKey();
  await assert.rejects(() => claimFaucet(address), refusedWith(400)); // no account
  chain.accounts.set(address, { usdc: null });
  await assert.rejects(() => claimFaucet(address), refusedWith(400)); // no trustline
  chain.accounts.set(address, { usdc: 0 });
  assert.equal((await claimFaucet(address)).amount, '5');
});

test('a payment that definitely failed gives the claim back', async () => {
  const address = onboarded();
  chain.behave.payment = ['fail'];
  await assert.rejects(() => claimFaucet(address), refusedWith(503));
  assert.equal(chain.accounts.get(address).usdc, 0);
  assert.equal((await claimFaucet(address)).amount, '5');
});

test('a chain outage before anything was sent gives the claim back', async () => {
  const address = onboarded();
  const srv = getServer();
  const real = srv.getAccount;
  srv.getAccount = async () => { throw new Error('rpc down'); };
  await assert.rejects(() => claimFaucet(address), /rpc down/).finally(() => { srv.getAccount = real; });
  assert.equal((await claimFaucet(address)).amount, '5');
});

test('a network server that is briefly behind does not fail the claim', async () => {
  const address = onboarded();
  chain.staleAccountReads = 2;
  assert.equal((await claimFaucet(address)).amount, '5');
  assert.equal(chain.count('payment'), 1);
});

test('a payment that may have landed keeps the claim: never paid twice', async () => {
  for (const behaviour of ['late', 'drop']) {
    const address = onboarded();
    chain.behave.payment = [behaviour];
    const result = await claimFaucet(address);
    assert.equal(result.pending, true);
    assert.match(result.hash, /^[0-9a-f]{64}$/);
    await assert.rejects(() => claimFaucet(address), refusedWith(409));
  }
  assert.equal(chain.count('payment'), 1);
});

test('faucet payments and settlements queue up instead of colliding', async () => {
  const people = [onboarded(), onboarded(), onboarded()];
  chain.questions.set('1', { payer: people[0], amount: 1n, status: 'Pending' });
  await Promise.all([...people.map(claimFaucet), refundQuestion('1')]);
  assert.equal(chain.calls.length, 4, 'every transaction went through first time');
});

test('a sequence number that went stale is retried with a fresh one', async () => {
  const address = onboarded();
  const srv = getServer();
  const real = srv.getAccount;
  let first = true;
  srv.getAccount = async (a) => {
    const account = await real(a);
    if (first) { first = false; chain.seq += 1n; }
    return account;
  };
  try {
    assert.equal((await claimFaucet(address)).pending, undefined);
  } finally {
    srv.getAccount = real;
  }
  assert.equal(chain.accounts.get(address).usdc, 5);
});

test('the daily cap stops payments, and the refused wallet can still claim tomorrow', async () => {
  const key = `faucet:day:${new Date().toISOString().slice(0, 10)}`;
  const before = await store.get(key);
  await store.set(key, 1000);
  const address = onboarded();
  await assert.rejects(() => claimFaucet(address), refusedWith(429));
  await store.set(key, before ?? 0);
  assert.equal((await claimFaucet(address)).amount, '5');
});

test('a store outage pays nobody', async () => {
  const address = onboarded();
  const real = store.setNX;
  store.setNX = async () => { throw new Error('store down'); };
  await assert.rejects(() => claimFaucet(address), /store down/).finally(() => { store.setNX = real; });
  assert.equal(chain.count('payment'), 0);
});
