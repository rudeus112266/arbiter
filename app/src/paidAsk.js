/**
 * Paid ask, step by step: quote -> the user confirms the price -> sign and pay
 * -> the backend verifies the payment on-chain -> poll until it settles.
 *
 * The rule that shapes this file: once a signed payment may have reached the
 * network, never ask for a second one. The question id is saved BEFORE the
 * payment is sent, and every ambiguous failure (lost reply, closed tab,
 * timeout) ends in "check whether question N was paid", never "pay again".
 *
 * No DOM here; fetch, storage, signing and time are injectable for tests.
 */
const PENDING_PREFIX = 'arbiter_pending_ask:';
// Matches setTimeout(60) in contractCalls.js: after this, an unseen payment can never land.
const PAYMENT_VALID_MS = 60_000;
const LEDGER_SLACK_MS = 15_000;

/** `paid`: 'no' = no money moved, 'maybe' = resume before trying again, 'yes' = paid, still settling. */
export class PaidAskError extends Error {
  constructor(message, paid = 'no') {
    super(message);
    this.name = 'PaidAskError';
    this.paid = paid;
  }
}

async function readJson(res) {
  return (await res.json().catch(() => null)) || {};
}

const isId = (v) => typeof v === 'string' && /^\d+$/.test(v);

export function createPaidAsk({
  base = '',
  buildSubmitXdr,
  storage,
  fetchFn = (...args) => fetch(...args),
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
}) {
  const key = (address) => PENDING_PREFIX + address;

  function getPending(address) {
    try {
      const p = JSON.parse(storage.getItem(key(address)));
      return p && isId(p.questionId) && typeof p.sentAt === 'number' ? p : null;
    } catch {
      return null;
    }
  }
  const clearPending = (address) => storage.removeItem(key(address));

  const post = (path, body, headers = {}) => fetchFn(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  /** Asks for a price. No money moves. `expectedContractId` guards against paying a different contract. */
  async function quote(question, tier, { expectedContractId } = {}) {
    const q = String(question || '').trim();
    if (!q) throw new PaidAskError('Type a question first.');
    const res = await post('/oracle', { question: q, tier });
    const body = await readJson(res);
    if (res.status !== 402) throw new PaidAskError(body.error || `Could not get a price (${res.status}).`);
    if (!isId(body.questionId) || !isId(body.amountStroops) || BigInt(body.amountStroops) <= 0n) {
      throw new PaidAskError('The server sent an invalid price. Nothing was charged.');
    }
    if (body.tier !== tier) throw new PaidAskError('The server priced a different option. Nothing was charged.');
    if (expectedContractId && body.contractId !== expectedContractId) {
      throw new PaidAskError('The server named an unexpected payment contract. Nothing was charged.');
    }
    return { ...body, question: q };
  }

  /** Signs and pays a quote the user has confirmed, then waits for the answer. */
  async function pay(quoted, { address, signTransaction, onProgress = () => {} }) {
    if (getPending(address)) {
      throw new PaidAskError('An earlier payment is still being checked. Resume it before asking again.', 'maybe');
    }
    onProgress('Preparing payment…');
    const xdr = await buildSubmitXdr(address, quoted.questionId, quoted.amountStroops);
    onProgress('Approve the payment in your wallet…');
    const signedXdr = await signTransaction(xdr);

    // Saved first: if storage is unavailable this throws before money can move.
    const pending = { questionId: quoted.questionId, question: quoted.question, sentAt: now() };
    storage.setItem(key(address), JSON.stringify(pending));

    onProgress('Sending payment…');
    let rejection = null;
    try {
      const res = await post('/sponsor/pay', { xdr: signedXdr, payerAddress: address, questionId: quoted.questionId });
      if (res.status === 429) {
        // Refused before it was relayed, so it is certain that nothing was sent.
        clearPending(address);
        throw new PaidAskError('Too many requests. Nothing was charged; try again in a minute.');
      }
      // Any other failure is ambiguous: the relay also reports an error when
      // its own request timed out after the network accepted the payment.
      if (!res.ok) rejection = (await readJson(res)).error || `payment relay returned ${res.status}`;
    } catch (err) {
      if (err instanceof PaidAskError) throw err;
      rejection = err.message;
    }
    return settle(address, pending, { onProgress, rejection });
  }

  /** Continues an ask that was interrupted after the payment was sent. */
  async function resume(address, { onProgress = () => {} } = {}) {
    const pending = getPending(address);
    return pending ? settle(address, pending, { onProgress }) : null;
  }

  async function settle(address, pending, { onProgress, rejection = null }) {
    await confirmPayment(address, pending, onProgress, rejection);
    const job = await waitForJob(pending, onProgress);
    clearPending(address);
    return job;
  }

  async function confirmPayment(address, pending, onProgress, rejection) {
    const deadline = pending.sentAt + PAYMENT_VALID_MS + LEDGER_SLACK_MS;
    for (;;) {
      onProgress('Confirming payment on the network…');
      // Taken before the request: "not visible" only proves anything if asked after the deadline.
      const askedAt = now();
      let res = null;
      let body = {};
      try {
        const existing = await fetchFn(`${base}/oracle/${pending.questionId}`);
        if (existing.ok) return; // already started, e.g. before a page refresh
        res = await post('/oracle', { question: pending.question }, {
          'X-Question-Id': pending.questionId,
          'X-Payment-Tx': 'verified-on-chain-by-question-id',
        });
        body = await readJson(res);
      } catch {
        res = null; // network blip: says nothing about the payment
      }
      if (res?.status === 202) return;
      if (res?.status === 400) {
        clearPending(address);
        throw new PaidAskError(
          `This question expired before the payment was confirmed. If you were charged, the contract lets anyone refund question ${pending.questionId} after its time limit.`,
          'maybe',
        );
      }
      const notVisible = res?.status === 402 && /not yet visible/.test(body.reason || '');
      if (notVisible && askedAt > deadline) {
        clearPending(address); // the signed payment has expired and was never applied
        throw new PaidAskError(`The payment did not go through, and you were not charged${rejection ? ` (${rejection})` : ''}.`);
      }
      if (askedAt > deadline) {
        throw new PaidAskError('We could not confirm your payment yet. Do not pay again; press Resume to check it.', 'maybe');
      }
      await sleepFn(4000); // stays under the 20-per-minute limit on POST /oracle
    }
  }

  async function waitForJob(pending, onProgress) {
    // Longest tier waits 45 s for people, then settles on-chain with retries.
    const giveUpAt = now() + 150_000;
    let missing = 0;
    while (now() < giveUpAt) {
      let res = null;
      try {
        res = await fetchFn(`${base}/oracle/${pending.questionId}`);
      } catch {
        // offline for a moment: keep waiting, the job runs on the server
      }
      if (res?.ok) {
        const job = await readJson(res);
        if (job.status === 'settled') return { questionId: pending.questionId, question: pending.question, ...job };
        onProgress(job.status === 'reconciling' ? 'Comparing answers…' : 'Paid. Waiting for people to answer…');
        missing = 0;
      } else if (res?.status === 404) {
        missing += 1;
        if (missing >= 5) break;
      }
      await sleepFn(1500);
    }
    throw new PaidAskError('Your payment went through, but the result is taking longer than expected. Press Resume to check again.', 'yes');
  }

  return { quote, pay, resume, getPending };
}

/** One plain sentence per outcome, so the page never shows an internal code. */
export function describeOutcome(job) {
  switch (job.outcome) {
    case 'resolved':
      return job.reconciliationMethod === 'llm-draft'
        ? { kind: 'resolved', title: 'AI draft, not checked by people', detail: '' }
        : { kind: 'resolved', title: 'Answered', detail: `${job.matchingWorkers?.length ?? 0} of ${job.quorumSize} people agreed` };
    case 'refunded':
    case 'lost_race_to_timeout_refund':
      return { kind: 'refunded', title: 'Refunded in full', detail: job.reason || 'People did not agree on an answer.' };
    case 'refund_pending_timeout':
    case 'settlement_unconfirmed':
      return { kind: 'pending', title: 'Still being settled', detail: 'The network did not confirm this in time. Arbiter keeps trying by itself; press Refresh in a few minutes to see the result.' };
    default:
      return { kind: 'pending', title: 'Status unknown', detail: 'Press Refresh in a minute to check again.' };
  }
}
