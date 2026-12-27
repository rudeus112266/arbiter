import { getKnownJobIds, getJob, updateJob } from './jobs.js';
import { getQuestionOnChain, refundQuestion } from './stellarClient.js';
import { verifyPayment, startFulfillment } from './oracle.js';
import { incrementStat } from './stats.js';
import { store } from './store.js';
import { logger } from './logger.js';

/**
 * Finishes paid questions that no running process is working on any more.
 * Answers in progress live in memory, so a restart or crash between payment
 * and settlement would otherwise leave the payer's money in escrow until
 * someone called refund_timeout() by hand.
 *
 * The chain is the only authority here: a question is refunded only if the
 * contract still says it is pending, and the contract itself rejects a second
 * settlement, so a race with a live process can never pay out twice.
 */
const SETTLE_GRACE_MS = 120_000; // answer window is over, reconcile + settle retries fit in this
const SWEEP_INTERVAL_MS = 60_000;
const RECENT_JOBS = 500;

// Reported to the payer as "not finished yet": the money's fate was unknown,
// or known to still be in escrow, when the live process gave up.
const UNFINISHED_OUTCOMES = new Set(['settlement_unconfirmed', 'refund_pending_timeout']);

export function isAbandoned(job, now) {
  return Boolean(job) && !job.sandbox && (job.status !== 'settled' || UNFINISHED_OUTCOMES.has(job.outcome))
    && now - Number(job.createdAt || 0) > Number(job.timeoutMs || 0) + SETTLE_GRACE_MS;
}

const liveDeps = {
  getKnownJobIds, getJob, updateJob, getQuestionOnChain, refundQuestion, incrementStat, now: () => Date.now(),
  // One process at a time per question; expires so a crashed claimant doesn't block recovery.
  claim: (id) => store.setNX(`recovery:${id}`, 1, SWEEP_INTERVAL_MS * 2),
};

/** One pass. Never throws; a question that fails is retried on a later pass. */
export async function recoverAbandonedJobs(deps = liveDeps) {
  const recovered = [];
  let ids = [];
  try {
    ids = (await deps.getKnownJobIds()).slice(0, RECENT_JOBS);
  } catch (err) {
    logger.error({ err }, 'recovery: could not list jobs');
  }
  for (const id of ids) {
    try {
      if (!isAbandoned(await deps.getJob(id), deps.now()) || !(await deps.claim(id))) continue;
      const patch = await settleAbandoned(id, deps);
      if (!patch) continue;
      // Job first, counter second, as in oracle.js: a job that isn't marked
      // finished was therefore never counted, so this counts it once.
      await deps.updateJob(id, { status: 'settled', ...patch });
      await deps.incrementStat(patch.outcome);
      recovered.push(id);
      logger.warn({ questionId: id, outcome: patch.outcome }, 'recovery: finished an abandoned question');
    } catch (err) {
      logger.error({ err, questionId: id }, 'recovery: failed, will retry');
    }
  }
  return recovered;
}

async function settleAbandoned(id, deps) {
  const reason = 'the service was interrupted before this question was settled';
  const onChain = await deps.getQuestionOnChain(id);
  if (!onChain) return null; // unreadable or never paid: claim nothing
  if (onChain.status === 'refunded') return { outcome: 'refunded', reason, refundTx: null };
  if (onChain.status === 'resolved') return { outcome: 'resolved', answer: null, reason: `${reason}; it was paid out but the answer text was lost` };
  if (onChain.status !== 'pending') return null;
  const { hash } = await deps.refundQuestion(id);
  return { outcome: 'refunded', reason, refundTx: hash };
}

/** Returns stop(), which resolves once a pass already under way is done. */
export function startRecovery() {
  let running = null;
  const pass = () => {
    running ??= recoverAbandonedJobs().finally(() => { running = null; });
  };
  const handle = setInterval(pass, SWEEP_INTERVAL_MS);
  handle.unref?.();
  pass();
  return async () => {
    clearInterval(handle);
    await running;
  };
}

/**
 * Starts work as soon as a sponsored payment has landed, instead of relying
 * on the payer's browser to come back and say so. Safe next to the client's
 * own request: startFulfillment() claims each question exactly once.
 */
export async function fulfillAfterPayment(questionId, {
  verify = verifyPayment, start = startFulfillment, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 6,
} = {}) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const v = await verify(questionId);
      if (v.ok) {
        await start(questionId, v.pending, v.tier, v.payerAddress);
        return true;
      }
      if (!/not yet visible/.test(v.reason || '')) return false;
    } catch (err) {
      logger.warn({ err, questionId }, 'could not verify a sponsored payment yet');
    }
    await sleep(2_000);
  }
  return false;
}
