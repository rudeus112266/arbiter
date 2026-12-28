import { createHash } from 'node:crypto';
import { nextQuestionId, stashQuestion, getStashedQuestion, dropStashedQuestion } from './pendingQuestions.js';
import { createJob, updateJob, getJob, claimJob } from './jobs.js';
import { dispatchAndCollect, recordOutcome, getSmoothedOnlineWorkerCount } from './dispatch.js';
import { reconcile, draftAnswer, quorumReached, turnoutSufficient } from './reconcile.js';
import { resolveQuestion, refundQuestion, getQuestionOnChain } from './stellarClient.js';
import { resolveTier, listTiersForClient, stroopsToUsdc, priceForTier } from './pricing.js';
import { incrementStat } from './stats.js';
import { recordPayerQuestion } from './payerIndex.js';
import { notifyWorker } from './push.js';
import { jobLogger } from './logger.js';
import { store } from './store.js';
import { trackWork } from './inflight.js';
import { config } from './config.js';

const IDEMPOTENCY_PREFIX = 'idempotency:';

export async function issueChallenge(questionText, tierKey, category) {
  const questionId = (await nextQuestionId()).toString();
  // Price is snapshotted NOW, at quote time, from a SMOOTHED (trailing-
  // average) worker-supply signal rather than the instantaneous online
  // count — connecting/disconnecting an SSE stream is free and instant, so
  // pricing off the raw count would reward a worker cartel that briefly
  // disconnects right before a question is asked (spiking the surge
  // multiplier) and reconnects in time to answer and split the inflated
  // pool. The smoothed signal is also snapshotted here, not recomputed at
  // payment-verification time, so a payer's price can never move out from
  // under them between quote and payment.
  const priced = priceForTier(tierKey, getSmoothedOnlineWorkerCount());

  await stashQuestion(questionId, {
    question: questionText,
    tierKey: priced.key,
    priceStroops: priced.priceStroops.toString(),
    quorumSize: priced.quorumSize,
    timeoutMs: priced.timeoutMs,
    category: category || null,
    createdAt: Date.now(),
  });

  return {
    questionId,
    amount: stroopsToUsdc(priced.priceStroops),
    amountStroops: priced.priceStroops.toString(),
    surgeMultiplier: priced.surgeMultiplier,
    asset: { code: config.usdc.code, issuer: config.usdc.issuer, sacId: config.usdc.sacId },
    contractId: config.contractId,
    network: config.networkPassphrase,
    tier: priced.key,
    tiers: listTiersForClient(),
    quorumSize: priced.quorumSize,
    timeoutMs: priced.timeoutMs,
    autoRefundAfterLedgers: config.timeoutLedgers,
    instructions:
      `Call submit(payer, ${questionId}, ${priced.priceStroops.toString()}) on contract ${config.contractId}, ` +
      'then retry POST /oracle with X-Payment-Tx and X-Question-Id headers. This call returns 202 immediately ' +
      `once payment is confirmed — poll GET /oracle/${questionId} for the result. If nobody settles this ` +
      `question within ${config.timeoutLedgers} ledgers of your payment landing, anyone (including you) may call ` +
      `refund_timeout(${questionId}) on the contract directly to reclaim your funds without this backend's help.`,
  };
}

/**
 * Wraps issueChallenge() with client-supplied idempotency-key support
 * (Stripe's convention: an `Idempotency-Key` header on a create-like call).
 * Without this, a client whose request timed out on THEIR end after the
 * server had already minted a questionId and responded would, on retry,
 * mint a SECOND questionId for what was semantically the same ask — no
 * funds are at risk either way (nothing is paid until submit() on-chain),
 * but it's confusing and wasteful. step 2 of the flow doesn't need this:
 * questionId itself is already a natural idempotency key there (see
 * startFulfillment's claimJob() usage).
 */
export async function issueChallengeIdempotent(questionText, tierKey, category, idempotencyKey) {
  if (!idempotencyKey) return issueChallenge(questionText, tierKey, category);

  // The request is part of the key: a reused key must never return the quote
  // for a different question.
  const cacheKey = IDEMPOTENCY_PREFIX + createHash('sha256').update(JSON.stringify([idempotencyKey, questionText, tierKey, category])).digest('hex');
  const cached = await store.get(cacheKey);
  if (cached) return cached;

  const challenge = await issueChallenge(questionText, tierKey, category);
  await store.set(cacheKey, challenge, config.pendingQuestionTtlMs);
  return challenge;
}

export async function verifyPayment(questionId) {
  const pending = await getStashedQuestion(questionId);
  if (!pending) return { ok: false, status: 400, reason: 'unknown or expired questionId' };

  const onChain = await getQuestionOnChain(questionId);
  if (!onChain) return { ok: false, status: 402, reason: 'payment not yet visible on-chain', pending };
  if (onChain.status !== 'pending') {
    return { ok: false, status: 402, reason: `question is ${onChain.status} on-chain, expected pending`, pending };
  }

  // Compare against the price actually quoted (snapshotted in the stash at
  // issueChallenge time), never a freshly recomputed surge price — the
  // whole point of quoting is that it doesn't move under the payer.
  const quotedPriceStroops = BigInt(pending.priceStroops);
  if (onChain.amount < quotedPriceStroops) {
    return { ok: false, status: 402, reason: 'on-chain payment amount is below the quoted price', pending };
  }

  const tier = { ...resolveTier(pending.tierKey), priceStroops: quotedPriceStroops };
  return { ok: true, pending, tier, payerAddress: onChain.payer };
}

/**
 * Kicks off dispatch/reconcile/settle in the background and returns
 * immediately with a job id. Replaces v1's design of holding the client's
 * HTTP request open for up to the quorum timeout, which is fragile against
 * proxies, mobile networks, and serverless/edge request timeouts.
 *
 * Idempotent on questionId: if a client retries step 2 of the /oracle flow
 * (network blip, timeout on their end) after the server already started
 * fulfillment, calling this again must NOT re-dispatch the question to
 * workers a second time or race a second resolve()/refund() attempt
 * against the first. questionId is already a unique, client-supplied key
 * at this point (it came from step 1), so it doubles as the natural
 * idempotency key here — no separate header needed for this step. Uses an
 * atomic claim (see jobs.js::claimJob) rather than a plain existence check,
 * since two truly concurrent retries could otherwise both observe "no job
 * yet" and both proceed.
 *
 * `payerAddress` is optional (the sandbox path has no real payer) and, when
 * present, is both stored on the job record (so the admin console's
 * Transactions view can show who asked) and indexed via
 * recordPayerQuestion — centralized here, the one place both the classic
 * submit()-based flow (verifyPayment) and the prepaid-balance flow
 * (askMetered) converge, instead of duplicated in each caller.
 */
export async function startFulfillment(questionId, pending, tier, payerAddress) {
  const claimed = await claimJob(questionId);
  if (!claimed) return { jobId: questionId };

  await createJob(questionId, {
    question: pending.question,
    tier: tier.key,
    quorumSize: tier.quorumSize,
    timeoutMs: tier.timeoutMs,
    amountStroops: tier.priceStroops.toString(),
    amount: stroopsToUsdc(tier.priceStroops),
    payer: payerAddress || null,
  });

  if (payerAddress) await recordPayerQuestion(payerAddress, questionId);

  trackWork(
    fulfillOracleCall(questionId, pending, tier)
      .catch(async (err) => {
        // fulfillOracleCall is written to always settle the escrow before
        // returning; this catch is a last-resort net so a bug there can't
        // leave the job record stuck in 'awaiting_workers' forever. What it
        // reports still comes from the chain, not from a guess.
        jobLogger(questionId).error({ err }, 'fulfillment crashed unexpectedly');
        const status = await readSettledStatus(questionId);
        await updateJob(questionId, { status: 'settled', reason: 'internal error while settling this question', ...outcomeFor(status) });
      })
      .catch((err) => jobLogger(questionId).error({ err }, 'could not record the outcome of a crashed fulfillment')),
  );

  return { jobId: questionId };
}

export async function getJobStatus(questionId) {
  return getJob(questionId);
}

async function fulfillOracleCall(questionId, pending, tier) {
  if (tier.instant) {
    return fulfillInstant(questionId, pending);
  }

  let submissions = [];
  try {
    submissions = await dispatchAndCollect(questionId, pending.question, {
      quorumSize: tier.quorumSize,
      timeoutMs: tier.timeoutMs,
      category: pending.category,
      preferEstablished: tier.preferEstablished,
    });
  } catch (err) {
    // dispatchAndCollect is designed to never reject, but guard anyway — an
    // empty submissions list still routes through reconcile()'s no-answers
    // path below, which forces a refund. Never let a dispatch failure be
    // the reason a payment goes unsettled.
    jobLogger(questionId).error({ err }, 'dispatch threw unexpectedly');
  }

  await updateJob(questionId, { status: 'reconciling', totalAnswers: submissions.length });

  const result = await reconcile(pending.question, submissions, questionId);

  const hasQuorum = quorumReached(result.matchingWorkerIds, tier.quorumSize);
  if (hasQuorum && result.confidence >= config.minConfidence) {
    await settleResolved(questionId, submissions, result);
  } else {
    const reason = hasQuorum || submissions.length === 0 ? undefined : describeMissedQuorum(submissions, result, tier.quorumSize);
    await settleRefunded(questionId, submissions, { ...result, reason }, {
      // Too few answers to compare: nobody was shown right or wrong, so
      // nobody's track record moves. Otherwise answering alone, unopposed,
      // would be a free way to look like an established worker.
      scoreWorkers: turnoutSufficient(submissions.length, tier.quorumSize),
    });
  }
}

/**
 * The `instant` tier's fulfillment: no human dispatch, no quorum wait —
 * generate a draft answer directly and settle immediately. There is no
 * human worker to pay here, so on success the platform address itself is
 * passed as resolve()'s sole "winner": it's the party that actually
 * provided the value (the LLM call), and the contract has no notion of who
 * a worker "is" beyond an address that gets credited — see charge()'s and
 * resolve()'s doc comments. Failure (no API key, Claude error) fails
 * closed exactly like the human path: refund, never charge for nothing.
 */
async function fulfillInstant(questionId, pending) {
  await updateJob(questionId, { status: 'reconciling', totalAnswers: 0 });

  const result = await draftAnswer(pending.question, questionId);

  if (result && result.consensus) {
    await settleResolved(questionId, [], result, { instant: true });
  } else {
    await settleRefunded(questionId, [], {
      consensus: null,
      confidence: 0,
      matchingWorkerIds: [],
      method: 'llm-draft-unavailable',
      reason: 'instant tier could not produce a draft answer (LLM unavailable or errored)',
    });
  }
}

const SETTLEMENT_READS = 4;

const statusOnChain = (questionId) =>
  getQuestionOnChain(questionId).then((q) => q?.status ?? null, () => null);

/**
 * The question's final on-chain status, or null if it can't be read. An
 * admin call that timed out on our side may still be on its way to a ledger,
 * so 'pending' and unreadable are looked at a few more times before being
 * believed. Used only once there is nothing left to submit.
 */
async function readSettledStatus(questionId) {
  let status = null;
  for (let i = 0; i < SETTLEMENT_READS; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, config.settlementRecheckMs));
    status = await statusOnChain(questionId);
    if (status === 'resolved' || status === 'refunded') break;
  }
  return status;
}

/** Job fields for what the chain says happened, when no transaction hash is known. */
export function outcomeFor(status) {
  if (status === 'resolved') return { outcome: 'resolved', payoutTx: null };
  if (status === 'refunded') return { outcome: 'refunded', refundTx: null };
  if (status === 'pending') {
    // Still in escrow. This is exactly what the contract's permissionless
    // refund_timeout() exists for: once TIMEOUT_LEDGERS pass, anyone —
    // including the payer's own client — can force the refund.
    return { outcome: 'refund_pending_timeout', refundTx: null, autoRefundAfterLedgers: config.timeoutLedgers };
  }
  return { outcome: 'settlement_unconfirmed', autoRefundAfterLedgers: config.timeoutLedgers };
}

/** Bookkeeping after the money has moved: a failure here is logged, never
 * allowed to change (or re-attempt) the settlement it describes. */
async function bookkeep(questionId, steps) {
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      jobLogger(questionId).error({ err }, 'post-settlement bookkeeping failed');
    }
  }
}

/**
 * Pays the winners, then reports. The instant tier passes no submissions:
 * its only "winner" is the platform address itself (see fulfillInstant).
 */
async function settleResolved(questionId, submissions, result, { instant = false } = {}) {
  const winners = instant ? [config.platformAddress] : result.matchingWorkerIds;
  const matchingSet = new Set(result.matchingWorkerIds);
  const losers = submissions.map((s) => s.workerId).filter((id) => !matchingSet.has(id));

  let hash;
  try {
    ({ hash } = await resolveQuestion(questionId, winners, losers));
  } catch (err) {
    // Don't guess at *why* resolve() failed by string-matching an opaque
    // XDR error — check the definitive source of truth instead.
    const status = await statusOnChain(questionId);
    if (status === 'refunded') {
      // A third party (most plausibly the payer) won the race against us
      // via the permissionless refund_timeout() escape hatch. That's an
      // inherent tension of that fail-safe, not a bug — tag it distinctly
      // so operators can see how often it actually happens in practice.
      return reportLostRace(questionId, submissions, result);
    }
    if (status !== 'resolved') {
      // Not paid out as far as we can tell. Fail closed: attempt a refund
      // rather than leaving the payer's money stuck mid-flight. That is safe
      // even if the resolve() lands meanwhile — the contract settles a
      // question once and rejects whichever call comes second.
      jobLogger(questionId).error({ err, status }, 'resolve() failed, falling back to refund');
      return settleRefunded(questionId, submissions, { ...result, reason: 'the on-chain payout failed' }, { attemptedResolve: { losers, instant } });
    }
    jobLogger(questionId).warn({ err }, 'resolve() reported a failure but had landed on-chain');
    hash = null;
  }
  await reportResolved(questionId, submissions, result, { hash, losers, instant });
}

async function reportResolved(questionId, submissions, result, { hash, losers, instant }) {
  await updateJob(questionId, {
    status: 'settled',
    outcome: 'resolved',
    answer: result.consensus,
    confidence: result.confidence,
    reconciliationMethod: result.method,
    totalAnswers: submissions.length,
    matchingWorkers: result.matchingWorkerIds,
    slashedWorkers: losers,
    payoutTx: hash,
    payoutModel: instant
      ? 'instant tier — no human worker involved, settled directly to the platform'
      : 'accrued-balance — matching workers were credited on-chain and withdraw() at their own discretion',
  });
  // Proactive "you got paid" push — a worker who answers once and closes
  // the tab has no other way to learn they were credited (the console
  // only shows it on the next visit/poll).
  for (const workerId of result.matchingWorkerIds) {
    notifyWorker(workerId, {
      title: 'You got paid on Arbiter',
      body: 'Your answer matched consensus — the payout is credited and ready to withdraw.',
      questionId: questionId.toString(),
      type: 'credited',
    }).catch(() => {});
  }
  await bookkeep(questionId, [
    () => recordReputationOutcomes(submissions, result.matchingWorkerIds),
    () => dropStashedQuestion(questionId),
    () => incrementStat('resolved'),
  ]);
}

async function reportLostRace(questionId, submissions, result) {
  jobLogger(questionId).warn('lost the settlement race to a third-party refund_timeout()');
  await updateJob(questionId, {
    status: 'settled',
    outcome: 'lost_race_to_timeout_refund',
    reason: "a third party (possibly the payer) force-refunded via refund_timeout() before this backend's resolve() landed",
    confidence: result.confidence,
    reconciliationMethod: result.method,
    totalAnswers: submissions.length,
  });
  await bookkeep(questionId, [
    () => recordReputationOutcomes(submissions, []),
    () => dropStashedQuestion(questionId),
    () => incrementStat('refunded'),
  ]);
}

/** `attemptedResolve` is set when a resolve() for this question was already
 * sent and its result lost, so it may still win over this refund. */
async function settleRefunded(questionId, submissions, result, { scoreWorkers = true, attemptedResolve = null } = {}) {
  let settlement;
  try {
    const { hash } = await refundQuestion(questionId);
    settlement = { outcome: 'refunded', refundTx: hash };
  } catch (err) {
    const status = await readSettledStatus(questionId);
    jobLogger(questionId).error({ err, status }, 'refund() reported a failure');
    if (status === 'resolved' && attemptedResolve) {
      return reportResolved(questionId, submissions, result, { hash: null, ...attemptedResolve });
    }
    settlement = outcomeFor(status);
  }

  const reason = settlement.outcome === 'settlement_unconfirmed'
    ? 'the settlement could not be confirmed on-chain yet'
    : result.reason || describeRefundReason(result);
  await updateJob(questionId, {
    status: 'settled',
    reason,
    confidence: result.confidence,
    reconciliationMethod: result.method,
    totalAnswers: submissions.length,
    ...settlement,
  });
  await bookkeep(questionId, [
    () => scoreWorkers && recordReputationOutcomes(submissions, result.matchingWorkerIds || []),
    ...(settlement.outcome === 'refunded' ? [() => dropStashedQuestion(questionId), () => incrementStat('refunded')] : []),
  ]);
}

function describeMissedQuorum(submissions, result, quorumSize) {
  const answered = submissions.length;
  return turnoutSufficient(answered, quorumSize)
    ? `only ${result.matchingWorkerIds.length} of ${quorumSize} verifiers agreed`
    : `only ${answered} of ${quorumSize} verifiers answered in time`;
}

function describeRefundReason(result) {
  if (result.method === 'no-answers') return 'no workers answered in time';
  return `confidence ${result.confidence.toFixed(2)} below MIN_CONFIDENCE threshold`;
}

async function recordReputationOutcomes(submissions, matchingWorkerIds) {
  const matchingSet = new Set(matchingWorkerIds);
  await Promise.all(submissions.map((s) => recordOutcome(s.workerId, matchingSet.has(s.workerId))));
}
