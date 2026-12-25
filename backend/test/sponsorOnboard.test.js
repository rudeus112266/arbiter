import './helpers/onboard-test-env.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, TransactionBuilder, Operation, Asset, Account, BASE_FEE, Memo, FeeBumpTransaction } from '@stellar/stellar-sdk';
import { assertOnboardTxShape, finalizeSponsoredOnboardTx, SponsorValidationError } from '../src/sponsor.js';
import { config } from '../src/config.js';
import { getAdminKeypair } from '../src/stellarClient.js';
import { store } from '../src/store.js';

const platform = getAdminKeypair();
const usdc = new Asset(config.usdc.code, config.usdc.issuer);

/** Builds the onboarding tx exactly like buildSponsoredOnboardTx, with hooks to tamper. */
function buildOnboard({ worker = Keypair.random().publicKey(), source = platform.publicKey(), fee = BASE_FEE, ops, memo, timeout = 180 } = {}) {
  const b = new TransactionBuilder(new Account(source, '10'), { fee, networkPassphrase: config.networkPassphrase });
  const list = ops ?? [
    Operation.beginSponsoringFutureReserves({ sponsoredId: worker }),
    Operation.createAccount({ destination: worker, startingBalance: '0' }),
    Operation.changeTrust({ asset: usdc, source: worker }),
    Operation.endSponsoringFutureReserves({ source: worker }),
  ];
  for (const op of list) b.addOperation(op);
  if (memo) b.addMemo(memo);
  return b.setTimeout(timeout).build();
}

const rejects = (tx, re) => assert.throws(() => assertOnboardTxShape(tx, platform.publicKey()), (err) => err instanceof SponsorValidationError && re.test(err.message));

test('the exact onboarding sandwich passes and returns the worker address', () => {
  const worker = Keypair.random().publicKey();
  assert.equal(assertOnboardTxShape(buildOnboard({ worker }), platform.publicKey()), worker);
});

test('a payment out of the platform account is refused (account-drain attempt)', () => {
  const attacker = Keypair.random().publicKey();
  rejects(buildOnboard({ ops: [Operation.payment({ destination: attacker, asset: Asset.native(), amount: '1000' })] }), /operations must be exactly/);
});

test('adding a signer or changing thresholds on the platform account is refused (takeover attempt)', () => {
  const attacker = Keypair.random().publicKey();
  rejects(buildOnboard({ ops: [Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 255 } })] }), /operations must be exactly/);
});

test('a valid sandwich with an extra operation appended is refused', () => {
  const worker = Keypair.random().publicKey();
  const ops = [
    Operation.beginSponsoringFutureReserves({ sponsoredId: worker }),
    Operation.createAccount({ destination: worker, startingBalance: '0' }),
    Operation.changeTrust({ asset: usdc, source: worker }),
    Operation.endSponsoringFutureReserves({ source: worker }),
    Operation.payment({ destination: worker, asset: Asset.native(), amount: '50' }),
  ];
  rejects(buildOnboard({ ops }), /operations must be exactly/);
});

test('a non-zero starting balance (platform funding the worker) is refused', () => {
  const worker = Keypair.random().publicKey();
  const ops = [
    Operation.beginSponsoringFutureReserves({ sponsoredId: worker }),
    Operation.createAccount({ destination: worker, startingBalance: '500' }),
    Operation.changeTrust({ asset: usdc, source: worker }),
    Operation.endSponsoringFutureReserves({ source: worker }),
  ];
  rejects(buildOnboard({ ops }), /zero balance/);
});

test('sponsoring one account while creating another is refused', () => {
  const a = Keypair.random().publicKey();
  const b = Keypair.random().publicKey();
  const ops = [
    Operation.beginSponsoringFutureReserves({ sponsoredId: a }),
    Operation.createAccount({ destination: b, startingBalance: '0' }),
    Operation.changeTrust({ asset: usdc, source: a }),
    Operation.endSponsoringFutureReserves({ source: a }),
  ];
  rejects(buildOnboard({ ops }), /createAccount/);
});

test('a trustline to a different asset is refused', () => {
  const worker = Keypair.random().publicKey();
  const fake = new Asset('USDC', Keypair.random().publicKey());
  const ops = [
    Operation.beginSponsoringFutureReserves({ sponsoredId: worker }),
    Operation.createAccount({ destination: worker, startingBalance: '0' }),
    Operation.changeTrust({ asset: fake, source: worker }),
    Operation.endSponsoringFutureReserves({ source: worker }),
  ];
  rejects(buildOnboard({ ops }), /USDC trustline/);
});

test('a transaction sourced by some other account is refused', () => {
  rejects(buildOnboard({ source: Keypair.random().publicKey() }), /source must be the platform/);
});

test('an inflated fee paid by the platform is refused', () => {
  rejects(buildOnboard({ fee: '100000' }), /fee exceeds/);
});

test('a transaction with no expiry is refused', () => {
  rejects(buildOnboard({ timeout: 0 }), /must expire/);
});

test('a memo is refused', () => {
  rejects(buildOnboard({ memo: Memo.text('hi') }), /memo/);
});

test('a fee-bump wrapper is refused', () => {
  const inner = buildOnboard();
  const bump = TransactionBuilder.buildFeeBumpTransaction(platform, '1000', inner, config.networkPassphrase);
  assert.ok(bump instanceof FeeBumpTransaction);
  rejects(bump, /non fee-bump/);
});

test('finalizeSponsoredOnboardTx refuses a drain tx before signing or touching Horizon', async () => {
  const tx = buildOnboard({ ops: [Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1000' })] });
  await assert.rejects(() => finalizeSponsoredOnboardTx(tx.toXDR()), SponsorValidationError);
  assert.equal(tx.signatures.length, 0);
});

test('finalizeSponsoredOnboardTx refuses garbage XDR with a validation error, not a crash', async () => {
  await assert.rejects(() => finalizeSponsoredOnboardTx('not-xdr'), SponsorValidationError);
});

test('a correctly-shaped tx this server never built is refused (no co-signing arbitrary sandwiches)', async () => {
  await assert.rejects(() => finalizeSponsoredOnboardTx(buildOnboard().toXDR()), (err) => err instanceof SponsorValidationError && /not built by this server/.test(err.message));
});

test('an expiry far beyond the build timeout is refused', () => {
  rejects(buildOnboard({ timeout: 86_400 }), /too far in the future/);
});

/** Records a tx the way buildSponsoredOnboardTx does, for finalize tests. */
async function remember(tx, worker) {
  await store.set(`onboard-tx:${tx.hash().toString('hex')}`, worker, 60_000);
}

test('a built tx registered for a DIFFERENT worker is refused', async () => {
  const worker = Keypair.random().publicKey();
  const tx = buildOnboard({ worker });
  await remember(tx, Keypair.random().publicKey());
  await assert.rejects(() => finalizeSponsoredOnboardTx(tx.toXDR()), SponsorValidationError);
});

test('a tx this server built passes validation once, then is single-use', async () => {
  const worker = Keypair.random().publicKey();
  const tx = buildOnboard({ worker });
  await remember(tx, worker);
  // Horizon points at a closed port, so getting past validation shows up as
  // a non-validation (network) error.
  await assert.rejects(() => finalizeSponsoredOnboardTx(tx.toXDR()), (err) => !(err instanceof SponsorValidationError));
  await assert.rejects(() => finalizeSponsoredOnboardTx(tx.toXDR()), SponsorValidationError);
});
