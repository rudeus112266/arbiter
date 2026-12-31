import { Horizon, TransactionBuilder, Operation, Asset, BASE_FEE, Address, xdr, nativeToScVal, StrKey } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getAdminKeypair, u64Arg, addressArg, serializePlatformTx } from './stellarClient.js';
import { withRetry } from './retry.js';
import { store } from './store.js';
import { logger } from './logger.js';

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

/** The onboarding transaction can't be applied any more (the platform's
 * sequence number moved, or the account changed since it was built), but
 * nothing is wrong with the request: build, sign and submit again. */
export class OnboardRetryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OnboardRetryError';
  }
}

/** Every sponsored signup locks some of the platform's XLM as reserves, and
 * settlements need that XLM for fees, so there is a limit per day. */
export class OnboardLimitError extends Error {
  constructor() {
    super('new wallet setup has reached its limit for today — try again tomorrow');
    this.name = 'OnboardLimitError';
  }
}

const onboardDayKey = () => `onboard:day:${new Date().toISOString().slice(0, 10)}`;
async function assertOnboardingOpen() {
  if (Number(await store.get(onboardDayKey())) >= config.onboardDailyMax) throw new OnboardLimitError();
}

export function usdcAsset() {
  return new Asset(config.usdc.code, config.usdc.issuer);
}

/** The account as Horizon sees it, or null if it doesn't exist yet. */
async function loadAccountOrNull(address, label) {
  try {
    return await withRetry(() => getHorizon().loadAccount(address), { ...HORIZON_RETRY_OPTS, label, isRetryable: (err) => horizonStatus(err) !== 404 });
  } catch (err) {
    if (horizonStatus(err) === 404) return null;
    throw err;
  }
}
const horizonStatus = (err) => err?.response?.status ?? err?.status;

export function hasUsdcTrustline(account) {
  return Boolean(account?.balances?.some((b) => b.asset_code === config.usdc.code && b.asset_issuer === config.usdc.issuer));
}

/** Whether `address` can receive test USDC right now. */
export async function canHoldUsdc(address) {
  return hasUsdcTrustline(await loadAccountOrNull(address, 'horizon.loadAccount(trustline)'));
}

/**
 * The standard Stellar "sponsored reserves" sandwich: the platform pays the
 * base reserve + fees for creating the worker's account and USDC trustline,
 * so a worker who has never held a stroop of XLM can still onboard. Someone
 * whose account already exists (their own wallet) gets the same sandwich
 * without createAccount, which would fail. Returns { xdr } — unsigned, for
 * the worker to co-sign; the platform's own signature is added in
 * finalizeSponsoredOnboardTx — or { alreadyOnboarded: true } when there is
 * nothing to do.
 */
export async function buildSponsoredOnboardTx(workerAddress) {
  const admin = getAdminKeypair();
  if (workerAddress === admin.publicKey() || workerAddress === config.usdc.issuer) {
    throw new SponsorValidationError('onboard: this address cannot be onboarded');
  }
  const existing = await loadAccountOrNull(workerAddress, 'horizon.loadAccount(worker)');
  if (hasUsdcTrustline(existing)) return { alreadyOnboarded: true };
  await assertOnboardingOpen();

  const platformAccount = await withRetry(() => getHorizon().loadAccount(admin.publicKey()), {
    ...HORIZON_RETRY_OPTS,
    label: 'horizon.loadAccount',
  });

  const builder = new TransactionBuilder(platformAccount, { fee: BASE_FEE, networkPassphrase: config.networkPassphrase })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: workerAddress }));
  if (!existing) builder.addOperation(Operation.createAccount({ destination: workerAddress, startingBalance: '0' }));
  const tx = builder
    .addOperation(Operation.changeTrust({ asset: usdcAsset(), source: workerAddress }))
    .addOperation(Operation.endSponsoringFutureReserves({ source: workerAddress }))
    .setTimeout(ONBOARD_TX_TIMEOUT_S)
    .build();

  // Remember exactly what we built, so finalize only ever co-signs a tx this
  // server produced for this worker — not merely one with the right shape.
  // The hash covers the whole tx body (source, seq, fee, ops, preconditions)
  // and not signatures, so the worker's signature doesn't change it.
  await store.set(onboardKey(tx.hash()), workerAddress, (ONBOARD_TX_TIMEOUT_S + 30) * 1000);
  return { xdr: tx.toXDR() };
}

// buildSponsoredOnboardTx sets BASE_FEE per op (at most 4 ops). Allow headroom for
// surge pricing, but never an arbitrary fee paid from the platform account.
const MAX_ONBOARD_FEE_STROOPS = 4 * Number(BASE_FEE) * 10;
const ONBOARD_TX_TIMEOUT_S = 180;
const onboardKey = (hash) => `onboard-tx:${hash.toString('hex')}`;

/**
 * The platform signature on an onboarding tx authorizes everything in it
 * whose source is the platform account, so the platform may only ever sign
 * the exact sponsored-reserves sandwich buildSponsoredOnboardTx() produces:
 * same source, one of its two exact operation lists (with or without
 * createAccount), one worker address throughout, the configured USDC asset
 * at the default limit, a zero starting balance, a bounded fee and an
 * expiry. Anything else is rejected before the key is touched.
 */
const ONBOARD_SHAPES = [
  ['beginSponsoringFutureReserves', 'createAccount', 'changeTrust', 'endSponsoringFutureReserves'], // new account
  ['beginSponsoringFutureReserves', 'changeTrust', 'endSponsoringFutureReserves'], // existing account, no trustline
];
const MAX_TRUST_LIMIT = '922337203685.4775807';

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
  const matches = (shape) => ops.length === shape.length && ops.every((op, i) => op.type === shape[i]);
  if (!ONBOARD_SHAPES.some(matches)) {
    fail(`operations must be exactly ${ONBOARD_SHAPES.map((shape) => shape.join(', ')).join(' or ')}`);
  }
  const byType = Object.fromEntries(ops.map((op) => [op.type, op]));
  const { beginSponsoringFutureReserves: begin, createAccount: create, changeTrust: trust, endSponsoringFutureReserves: end } = byType;
  const worker = begin.sponsoredId;
  if (!StrKey.isValidEd25519PublicKey(worker) || worker === platformPublicKey) fail('invalid worker address');
  const platformSourced = (op) => op.source === undefined || op.source === platformPublicKey;
  if (!platformSourced(begin) || (create && !platformSourced(create))) fail('sponsor operations must be sourced by the platform');
  if (create && (create.destination !== worker || Number(create.startingBalance) !== 0)) fail('createAccount must create the sponsored worker with a zero balance');
  if (trust.source !== worker || !(trust.line instanceof Asset) || !trust.line.equals(usdcAsset())) fail('changeTrust must add the USDC trustline on the worker account');
  if (trust.limit !== MAX_TRUST_LIMIT) fail('changeTrust must use the default limit');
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
  try {
    // Queued behind settlements: submitted alongside one, whichever landed
    // second would fail on the sequence number, and it could be the payout.
    // Checked and counted inside the queue, so signups can't overshoot.
    const res = await serializePlatformTx(async () => {
      await assertOnboardingOpen();
      const sent = await withRetry(() => getHorizon().submitTransaction(tx), {
        ...HORIZON_RETRY_OPTS,
        label: 'horizon.submitTransaction(onboard)',
      });
      await store.incr(onboardDayKey(), 48 * 60 * 60 * 1000)
        .catch((err) => logger.error({ err }, 'could not count a sponsored signup'));
      return sent;
    });
    return { hash: res.hash };
  } catch (err) {
    if (onboardCanBeRebuilt(err)) throw new OnboardRetryError('onboarding was overtaken by another transaction — build and sign it again');
    throw err;
  }
}

/** Horizon rejections that a freshly built transaction would not hit: the
 * platform's sequence number was used by someone else's signup or payout in
 * the meantime, the time bounds ran out, or the account was created since. */
function onboardCanBeRebuilt(err) {
  // The SDK hands back either the HTTP response or just its body.
  const codes = (err?.response?.data ?? err?.response)?.extras?.result_codes ?? {};
  return ['tx_bad_seq', 'tx_too_late'].includes(codes.transaction) || Boolean(codes.operations?.includes('op_already_exists'));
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

function expectedHostFunctionBytes(functionName, args, contractId) {
  const invokeArgs = new xdr.InvokeContractArgs({
    contractAddress: new Address(contractId).toScAddress(),
    functionName,
    args,
  });
  return xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs).toXDR('raw');
}

function assertSingleMatchingInvocation(tx, label, functionName, args, contractId) {
  const ops = tx.operations;
  if (!ops || ops.length !== 1) {
    throw new Error(`${label}: expected exactly one operation in the submitted transaction`);
  }
  const op = ops[0];
  if (op.type !== 'invokeHostFunction') {
    throw new Error(`${label}: expected an invokeHostFunction operation`);
  }

  const actualBytes = op.func.toXDR('raw');
  const expectedBytes = expectedHostFunctionBytes(functionName, args, contractId);
  if (!actualBytes.equals(expectedBytes)) {
    throw new Error(`${label}: transaction does not match the expected ${functionName}() call for this contract`);
  }
}

export async function relayFeeBump(signedInnerXdr, label, functionName, args, contractId = config.contractId) {
  const innerTx = TransactionBuilder.fromXDR(signedInnerXdr, config.networkPassphrase);
  // Deliberately OUTSIDE the retry below: a deterministic validation check
  // must fail once and immediately, not get retried against unchanged input.
  assertSingleMatchingInvocation(innerTx, label, functionName, args, contractId);

  const admin = getAdminKeypair();
  const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(admin, BASE_FEE, innerTx, config.networkPassphrase);
  // The fee includes whatever resource fee the inner transaction declares,
  // which its author chose, so it is bounded before the platform signs.
  if (BigInt(feeBumpTx.fee) > BigInt(config.maxRelayFeeStroops)) {
    throw new Error(`${label}: the network fee is above the ${config.maxRelayFeeStroops} stroops this server will pay`);
  }
  feeBumpTx.sign(admin);

  try {
    const res = await withRetry(() => getHorizon().submitTransaction(feeBumpTx), {
      ...HORIZON_RETRY_OPTS,
      timeoutMs: 20_000, // Horizon replies only once the transaction is in a ledger
      label: `horizon.submitTransaction(${label})`,
    });
    return { hash: res.hash };
  } catch (err) {
    const status = horizonStatus(err);
    if (status >= 400 && status < 500 && status !== 429) throw err; // refused
    // No reply either way, but it may well have landed: ask the ledger.
    const hash = feeBumpTx.hash().toString('hex');
    if (await landedOnChain(hash)) return { hash };
    throw Object.assign(new Error('the network did not confirm the transaction', { cause: err }), { unconfirmed: true });
  }
}

async function landedOnChain(hash) {
  for (let look = 0; look < 4; look += 1) {
    if (look > 0) await new Promise((r) => setTimeout(r, config.settlementRecheckMs));
    try {
      return (await getHorizon().transactions().transaction(hash).call()).successful;
    } catch {
      // not in a ledger yet, or unreadable
    }
  }
  return false;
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
