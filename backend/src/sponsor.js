import { Horizon, TransactionBuilder, Operation, Asset, BASE_FEE, Address, xdr, nativeToScVal, StrKey } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getAdminKeypair, u64Arg, addressArg } from './stellarClient.js';
import { withRetry } from './retry.js';
import { store } from './store.js';

// Horizon submission is safe to retry as a whole: a resubmission of the
// same already-signed transaction either succeeds once or comes back with
// a definitive rejection (e.g. tx_bad_seq if an earlier attempt actually
// landed) — Stellar's sequence-number model rules out a double-spend from
// retrying, the same reasoning stellarClient.js's invokeAsAdmin relies on.
const HORIZON_RETRY_OPTS = { attempts: 2, timeoutMs: 10_000, baseDelayMs: 300 };

let horizonServer = null;
export function getHorizon() {
  if (!horizonServer) {
    horizonServer = new Horizon.Server(config.horizonUrl, { allowHttp: config.horizonUrl.startsWith('http://') });
  }
  return horizonServer;
}

/** A request that fails a sponsorship shape check — the caller's fault
 * (HTTP 400), as opposed to a Horizon/network failure. */
export class SponsorValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SponsorValidationError';
  }
}

function usdcAsset() {
  return new Asset(config.usdc.code, config.usdc.issuer);
}

/**
 * The standard Stellar "sponsored reserves" sandwich: the platform pays the
 * base reserve + fees for creating the worker's account and USDC trustline,
 * so a worker who has never held a stroop of XLM can still onboard. Returns
 * unsigned XDR for the worker to co-sign; the platform's own signature is
 * added in finalizeSponsoredOnboardTx.
 */
export async function buildSponsoredOnboardTx(workerAddress) {
  const admin = getAdminKeypair();
  const platformAccount = await withRetry(() => getHorizon().loadAccount(admin.publicKey()), {
    ...HORIZON_RETRY_OPTS,
    label: 'horizon.loadAccount',
  });

  const tx = new TransactionBuilder(platformAccount, { fee: BASE_FEE, networkPassphrase: config.networkPassphrase })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: workerAddress }))
    .addOperation(Operation.createAccount({ destination: workerAddress, startingBalance: '0' }))
    .addOperation(Operation.changeTrust({ asset: usdcAsset(), source: workerAddress }))
    .addOperation(Operation.endSponsoringFutureReserves({ source: workerAddress }))
    .setTimeout(ONBOARD_TX_TIMEOUT_S)
    .build();

  // Remember exactly what we built, so finalize only ever co-signs a tx this
  // server produced for this worker — not merely one with the right shape.
  // The hash covers the whole tx body (source, seq, fee, ops, preconditions)
  // and not signatures, so the worker's signature doesn't change it.
  await store.set(onboardKey(tx.hash()), workerAddress, (ONBOARD_TX_TIMEOUT_S + 30) * 1000);
  return tx.toXDR();
}

// buildSponsoredOnboardTx sets BASE_FEE per op (4 ops). Allow headroom for
// surge pricing, but never an arbitrary fee paid from the platform account.
const MAX_ONBOARD_FEE_STROOPS = 4 * Number(BASE_FEE) * 10;
const ONBOARD_TX_TIMEOUT_S = 180;
const onboardKey = (hash) => `onboard-tx:${hash.toString('hex')}`;

/**
 * The platform signature on an onboarding tx authorizes everything in it
 * whose source is the platform account, so the platform may only ever sign
 * the exact sponsored-reserves sandwich buildSponsoredOnboardTx() produces:
 * same source, same four operations in the same order, one worker address
 * throughout, the configured USDC asset, a zero starting balance, a bounded
 * fee and an expiry. Anything else is rejected before the key is touched.
 */
export function assertOnboardTxShape(tx, platformPublicKey) {
  const fail = (why) => {
    throw new SponsorValidationError(`onboard: ${why}`);
  };
  if (!tx || tx.innerTransaction || !Array.isArray(tx.operations)) fail('expected a plain (non fee-bump) transaction');
  if (tx.source !== platformPublicKey) fail('transaction source must be the platform account');
  if (Number(tx.fee) > MAX_ONBOARD_FEE_STROOPS) fail(`fee exceeds ${MAX_ONBOARD_FEE_STROOPS} stroops`);
  if (!tx.timeBounds || Number(tx.timeBounds.maxTime) === 0) fail('transaction must expire (timebounds maxTime required)');
  if (Number(tx.timeBounds.maxTime) > Math.floor(Date.now() / 1000) + ONBOARD_TX_TIMEOUT_S + 60) fail('transaction expiry is too far in the future');
  if (tx.memo && tx.memo.type !== 'none') fail('memo not allowed');

  const ops = tx.operations;
  const expected = ['beginSponsoringFutureReserves', 'createAccount', 'changeTrust', 'endSponsoringFutureReserves'];
  if (ops.length !== expected.length || ops.some((op, i) => op.type !== expected[i])) {
    fail(`operations must be exactly ${expected.join(', ')}`);
  }
  const [begin, create, trust, end] = ops;
  const worker = begin.sponsoredId;
  if (!StrKey.isValidEd25519PublicKey(worker) || worker === platformPublicKey) fail('invalid worker address');
  const platformSourced = (op) => op.source === undefined || op.source === platformPublicKey;
  if (!platformSourced(begin) || !platformSourced(create)) fail('sponsor operations must be sourced by the platform');
  if (create.destination !== worker || Number(create.startingBalance) !== 0) fail('createAccount must create the sponsored worker with a zero balance');
  if (trust.source !== worker || !(trust.line instanceof Asset) || !trust.line.equals(usdcAsset())) fail('changeTrust must add the USDC trustline on the worker account');
  if (end.source !== worker) fail('endSponsoringFutureReserves must be sourced by the worker');
  return worker;
}

export async function finalizeSponsoredOnboardTx(workerSignedXdr) {
  let tx;
  try {
    tx = TransactionBuilder.fromXDR(workerSignedXdr, config.networkPassphrase);
  } catch {
    throw new SponsorValidationError('onboard: xdr is not a valid transaction');
  }
  const admin = getAdminKeypair();
  const worker = assertOnboardTxShape(tx, admin.publicKey());
  const key = onboardKey(tx.hash());
  if ((await store.get(key)) !== worker) {
    throw new SponsorValidationError('onboard: transaction was not built by this server for this worker, or has expired — call /sponsor/onboard/build again');
  }
  await store.delete(key); // single use
  tx.sign(admin);
  const res = await withRetry(() => getHorizon().submitTransaction(tx), {
    ...HORIZON_RETRY_OPTS,
    label: 'horizon.submitTransaction(onboard)',
  });
  return { hash: res.hash };
}

// ---------------------------------------------------------------------
// Fee-bump relay. Wraps an already-signed inner transaction (a payer's or
// worker's own contract call) in a Stellar fee-bump transaction funded by
// the platform key, so that account never needs to hold XLM for network
// fees. This is what lets payers pay for questions, and workers stake or
// withdraw, while holding zero XLM.
//
// CRITICAL SECURITY CHECK, shared by every relay below: assert the inner
// tx contains EXACTLY ONE invokeHostFunction operation whose invoked
// function (contract address + method name + args) byte-for-byte matches
// an expected call against our own contract id. We compare only the
// invoked-function bytes, not the whole operation — auth entries get
// populated during simulation in ways that can't be predicted ahead of
// time. The sole purpose of this check is to stop these endpoints being
// abused as an open fee relay for arbitrary transactions; real
// authorization is still enforced by the network at apply time (the inner
// tx must already carry the caller's own signature).
// ---------------------------------------------------------------------

function expectedHostFunctionBytes(functionName, args) {
  const invokeArgs = new xdr.InvokeContractArgs({
    contractAddress: new Address(config.contractId).toScAddress(),
    functionName,
    args,
  });
  return xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs).toXDR('raw');
}

function assertSingleMatchingInvocation(tx, label, functionName, args) {
  const ops = tx.operations;
  if (!ops || ops.length !== 1) {
    throw new Error(`${label}: expected exactly one operation in the submitted transaction`);
  }
  const op = ops[0];
  if (op.type !== 'invokeHostFunction') {
    throw new Error(`${label}: expected an invokeHostFunction operation`);
  }

  const actualBytes = op.func.toXDR('raw');
  const expectedBytes = expectedHostFunctionBytes(functionName, args);
  if (!actualBytes.equals(expectedBytes)) {
    throw new Error(`${label}: transaction does not match the expected ${functionName}() call for this contract`);
  }
}

async function relayFeeBump(signedInnerXdr, label, functionName, args) {
  const innerTx = TransactionBuilder.fromXDR(signedInnerXdr, config.networkPassphrase);
  // Deliberately OUTSIDE the retry below: a deterministic validation check
  // must fail once and immediately, not get retried against unchanged input.
  assertSingleMatchingInvocation(innerTx, label, functionName, args);

  const admin = getAdminKeypair();
  const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(admin, BASE_FEE, innerTx, config.networkPassphrase);
  feeBumpTx.sign(admin);

  const res = await withRetry(() => getHorizon().submitTransaction(feeBumpTx), {
    ...HORIZON_RETRY_OPTS,
    label: `horizon.submitTransaction(${label})`,
  });
  return { hash: res.hash };
}

/** Relays a payer's own submit(payer, questionId, amountStroops) call. */
export async function feeBumpSubmitPayment(signedInnerXdr, payerAddress, questionId, amountStroops) {
  return relayFeeBump(signedInnerXdr, 'sponsor/pay', 'submit', [
    addressArg(payerAddress),
    u64Arg(questionId),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

/** Relays a worker's own stake(worker, amountStroops) call. */
export async function feeBumpStake(signedInnerXdr, workerAddress, amountStroops) {
  return relayFeeBump(signedInnerXdr, 'sponsor/stake', 'stake', [
    addressArg(workerAddress),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

/** Relays a worker's own withdraw(worker, amountStroops) call. */
export async function feeBumpWithdraw(signedInnerXdr, workerAddress, amountStroops) {
  return relayFeeBump(signedInnerXdr, 'sponsor/withdraw', 'withdraw', [
    addressArg(workerAddress),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

/** Relays a worker's own withdraw_to(worker, beneficiary, amountStroops)
 * call — same balance draw-down and same require_auth as withdraw(), just
 * routing the payout to a different address than the signing key. */
export async function feeBumpWithdrawTo(signedInnerXdr, workerAddress, beneficiaryAddress, amountStroops) {
  return relayFeeBump(signedInnerXdr, 'sponsor/withdraw', 'withdraw_to', [
    addressArg(workerAddress),
    addressArg(beneficiaryAddress),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}
