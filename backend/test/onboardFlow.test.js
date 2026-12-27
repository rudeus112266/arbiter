import './helpers/chainEnv.js';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Keypair, TransactionBuilder, Operation, Asset, Account, BASE_FEE, Horizon } from '@stellar/stellar-sdk';
import { chain, horizonError } from './helpers/fakeChain.js';
import {
  buildSponsoredOnboardTx, finalizeSponsoredOnboardTx, assertOnboardTxShape, getHorizon, OnboardRetryError, SponsorValidationError,
} from '../src/sponsor.js';
import { refundQuestion } from '../src/stellarClient.js';
import { config } from '../src/config.js';

const platform = process.env.PLATFORM_ADDRESS;
beforeEach(() => chain.reset());

function sign(xdr, kp) {
  const tx = TransactionBuilder.fromXDR(xdr, config.networkPassphrase);
  tx.sign(kp);
  return tx.toXDR();
}
const opsOf = (xdr) => TransactionBuilder.fromXDR(xdr, config.networkPassphrase).operations.map((op) => op.type);

test('a brand-new address gets the four-operation sandwich and ends up with a trustline', async () => {
  const kp = Keypair.random();
  const { xdr } = await buildSponsoredOnboardTx(kp.publicKey());
  assert.deepEqual(opsOf(xdr), ['beginSponsoringFutureReserves', 'createAccount', 'changeTrust', 'endSponsoringFutureReserves']);
  assert.match((await finalizeSponsoredOnboardTx(sign(xdr, kp))).hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(chain.accounts.get(kp.publicKey()), { usdc: 0 });
});

test('an existing account without a trustline gets the same sandwich minus createAccount', async () => {
  const kp = Keypair.random();
  chain.accounts.set(kp.publicKey(), { usdc: null });
  const { xdr } = await buildSponsoredOnboardTx(kp.publicKey());
  assert.deepEqual(opsOf(xdr), ['beginSponsoringFutureReserves', 'changeTrust', 'endSponsoringFutureReserves']);
  await finalizeSponsoredOnboardTx(sign(xdr, kp));
  assert.deepEqual(chain.applied, [['onboard', kp.publicKey(), false]]);
  await assert.rejects(() => finalizeSponsoredOnboardTx(sign(xdr, kp)), SponsorValidationError, 'single use');
});

test('an account that already has the trustline has nothing to do', async () => {
  const address = Keypair.random().publicKey();
  chain.accounts.set(address, { usdc: 3 });
  assert.deepEqual(await buildSponsoredOnboardTx(address), { alreadyOnboarded: true });
});

test('the platform itself cannot be onboarded', async () => {
  await assert.rejects(() => buildSponsoredOnboardTx(platform), SponsorValidationError);
});

test('two signups at the same moment: one lands, the other is told to rebuild, and then lands', async () => {
  const [a, b] = [Keypair.random(), Keypair.random()];
  const built = await Promise.all([a, b].map((kp) => buildSponsoredOnboardTx(kp.publicKey())));
  const results = await Promise.allSettled([a, b].map((kp, i) => finalizeSponsoredOnboardTx(sign(built[i].xdr, kp))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const loser = results.findIndex((r) => r.status === 'rejected');
  assert.ok(results[loser].reason instanceof OnboardRetryError);
  const kp = [a, b][loser];
  await finalizeSponsoredOnboardTx(sign((await buildSponsoredOnboardTx(kp.publicKey())).xdr, kp));
  assert.equal(chain.accounts.size, 2);
});

test('a signup never knocks out a settlement running at the same time', async () => {
  const kp = Keypair.random();
  chain.questions.set('1', { payer: platform, amount: 1n, status: 'Pending' });
  const { xdr } = await buildSponsoredOnboardTx(kp.publicKey());
  const [refund, signup] = await Promise.allSettled([refundQuestion('1'), finalizeSponsoredOnboardTx(sign(xdr, kp))]);
  assert.equal(refund.status, 'fulfilled');
  assert.equal(chain.calls.filter((c) => c === 'refund').length, 1, 'the refund did not need a retry');
  assert.ok(signup.reason instanceof OnboardRetryError);
});

test('an account created by someone else between build and submit is retryable; other failures are not', async () => {
  const horizon = getHorizon();
  const real = horizon.submitTransaction;
  const submitFailing = async (err) => {
    const kp = Keypair.random();
    const { xdr } = await buildSponsoredOnboardTx(kp.publicKey());
    horizon.submitTransaction = async () => { throw err; };
    try {
      return await finalizeSponsoredOnboardTx(sign(xdr, kp)).catch((e) => e);
    } finally {
      horizon.submitTransaction = real;
    }
  };
  assert.ok((await submitFailing(horizonError(400, 'tx_failed', ['op_success', 'op_already_exists']))) instanceof OnboardRetryError);
  assert.ok((await submitFailing(horizonError(400, 'tx_too_late'))) instanceof OnboardRetryError);
  for (const err of [horizonError(400, 'tx_bad_auth'), horizonError(400, 'tx_failed', ['op_low_reserve']), horizonError(400)]) {
    const got = await submitFailing(err);
    assert.ok(!(got instanceof OnboardRetryError) && !(got instanceof SponsorValidationError));
  }
});

test('the real SDK error for a tx_bad_seq reply over HTTP is recognised', async () => {
  const kp = Keypair.random();
  const { xdr } = await buildSponsoredOnboardTx(kp.publicKey());
  const web = createServer((req, res) => {
    req.resume();
    res.writeHead(400, { 'Content-Type': 'application/problem+json' });
    res.end(JSON.stringify({ status: 400, title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_bad_seq' } } }));
  }).listen(0);
  const horizon = getHorizon();
  const real = horizon.submitTransaction;
  const sdk = new Horizon.Server(`http://127.0.0.1:${web.address().port}`, { allowHttp: true });
  horizon.submitTransaction = (tx) => sdk.submitTransaction(tx);
  try {
    await assert.rejects(() => finalizeSponsoredOnboardTx(sign(xdr, kp)), OnboardRetryError);
  } finally {
    horizon.submitTransaction = real;
    web.close();
  }
});

test('the real SDK error for a missing account over HTTP means "new account", an outage does not', async () => {
  let status = 404;
  const web = createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/problem+json' });
    res.end(JSON.stringify({ status, title: 'x' }));
  }).listen(0);
  const horizon = getHorizon();
  const real = horizon.loadAccount;
  const sdk = new Horizon.Server(`http://127.0.0.1:${web.address().port}`, { allowHttp: true });
  horizon.loadAccount = (address) => (address === platform ? real(address) : sdk.loadAccount(address));
  try {
    assert.equal(opsOf((await buildSponsoredOnboardTx(Keypair.random().publicKey())).xdr).length, 4);
    status = 503;
    await assert.rejects(() => buildSponsoredOnboardTx(Keypair.random().publicKey()));
  } finally {
    horizon.loadAccount = real;
    web.close();
  }
});

// --- the second allowed shape is exact too ---------------------------------

const usdc = new Asset(config.usdc.code, config.usdc.issuer);
function rejectsShape(ops, re) {
  const builder = new TransactionBuilder(new Account(platform, '10'), { fee: BASE_FEE, networkPassphrase: config.networkPassphrase });
  for (const op of ops) builder.addOperation(op);
  assert.throws(() => assertOnboardTxShape(builder.setTimeout(180).build(), platform), (err) => err instanceof SponsorValidationError && re.test(err.message));
}

test('trustline-only variants that differ in any way are refused', () => {
  const w = Keypair.random().publicKey();
  const other = Keypair.random().publicKey();
  const begin = Operation.beginSponsoringFutureReserves({ sponsoredId: w });
  const trust = Operation.changeTrust({ asset: usdc, source: w });
  const end = Operation.endSponsoringFutureReserves({ source: w });
  rejectsShape([begin, trust], /exactly/);
  rejectsShape([trust, begin, end], /exactly/);
  rejectsShape([begin, trust, end, Operation.payment({ destination: w, asset: Asset.native(), amount: '1' })], /exactly/);
  rejectsShape([begin, trust, trust, end], /exactly/);
  rejectsShape([begin, Operation.payment({ destination: w, asset: usdc, amount: '1' }), end], /exactly/);
  rejectsShape([begin, Operation.changeTrust({ asset: usdc, source: other }), end], /trustline/);
  rejectsShape([begin, Operation.changeTrust({ asset: usdc }), end], /trustline/);
  rejectsShape([begin, Operation.changeTrust({ asset: new Asset('USDC', other), source: w }), end], /trustline/);
  rejectsShape([begin, Operation.changeTrust({ asset: usdc, source: w, limit: '1' }), end], /default limit/);
  rejectsShape([begin, trust, Operation.endSponsoringFutureReserves({ source: other })], /endSponsoring/);
  rejectsShape([Operation.beginSponsoringFutureReserves({ sponsoredId: w, source: other }), trust, end], /sourced by the platform/);
});
