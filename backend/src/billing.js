import { randomBytes, timingSafeEqual } from 'node:crypto';
import Stripe from 'stripe';
import { store } from './store.js';
import { config } from './config.js';
import { hashApiKey } from './apiKeyAuth.js';
import { logger } from './logger.js';

/**
 * The non-crypto onramp: a fiat customer pays via Stripe and is issued an
 * API key instead of ever touching a Stellar wallet. Every fiat-paid
 * question still settles on-chain — from ONE pooled balance under
 * config.billing.fiatPoolAddress, charged via the exact same
 * askMetered()/chargeBalance() path the wallet-based prepaid flow already
 * uses (see metered.js) — this module only handles how a customer gets
 * credit and how much of it they have, never the on-chain settlement
 * itself.
 */

let stripeClient = null;
function getStripe() {
  if (!stripeClient) stripeClient = new Stripe(config.billing.stripeSecretKey);
  return stripeClient;
}

/** Test seam: swap in a fake Stripe client (pass null to restore). */
export function setStripeClientForTests(client) {
  stripeClient = client;
}

export function isBillingConfigured() {
  return Boolean(config.billing.stripeSecretKey && config.billing.stripeWebhookSecret && config.billing.fiatPoolAddress);
}

function generateAccountId() {
  return `acct_${randomBytes(12).toString('hex')}`;
}

function generateApiKey() {
  return `ak_live_${randomBytes(32).toString('hex')}`;
}

export async function getCreditBalanceStroops(accountId) {
  return (await store.get(`credit:${accountId}`)) || 0;
}

/**
 * Reserves up to `maxStroops` BEFORE the real, possibly-lower surge price
 * is known — askMetered() only reveals the actual price it charged in its
 * return value (amountStroops), by which point the on-chain charge has
 * already happened and can't be undone. Reserving the worst case
 * (tier.priceStroops * MAX_SURGE_MULTIPLIER, see pricing.js) up front, then
 * refunding the difference via settleReservation(), means the ledger can
 * never go negative and a customer can never be charged more than their
 * balance covers, without needing to predict the exact price in advance.
 */
export async function reserveCredit(accountId, maxStroops) {
  return store.decrIfAtLeast(`credit:${accountId}`, maxStroops);
}

/** Credits back the unused portion of a reservation. Pass actualStroops=0
 * to refund the reservation in full (the downstream charge failed
 * entirely — e.g. the pooled on-chain balance itself was insufficient). */
export async function settleReservation(accountId, reservedStroops, actualStroops) {
  const refund = reservedStroops - actualStroops;
  if (refund > 0) await store.incrBy(`credit:${accountId}`, refund);
}

/**
 * Redirect targets for Checkout must be on an explicitly configured origin.
 * Unlike CORS, there is no wide-open mode: with ALLOWED_ORIGINS='*' every
 * redirect is refused, so billing can't run on the dev default.
 */
export function isAllowedRedirectUrl(url) {
  if (config.allowedOrigins.includes('*')) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.hostname === 'localhost') && config.allowedOrigins.includes(u.origin);
  } catch {
    return false;
  }
}

// Longer than the slowest delayed payment method (bank debits can take
// several business days to report async_payment_succeeded).
const CLAIM_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const CLAIM_LOCK_MS = 30_000;

function withRedirectParams(url, redirectToken) {
  // Stripe substitutes the literal {CHECKOUT_SESSION_ID}; URL() would
  // percent-encode the braces, so append it as text.
  return `${url}${url.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}&claim=${redirectToken}`;
}

/**
 * Creates a Stripe Checkout Session for a new account. No API key exists
 * yet. Claiming the key later takes TWO halves that never travel together:
 *   - claimSecret: returned only in this JSON response, to whoever started
 *     checkout (keep it in the page, e.g. sessionStorage);
 *   - redirectToken: only in the success redirect, i.e. in the browser of
 *     whoever actually completed payment.
 * A leaked redirect URL (history, Referer, logs) lacks the claimSecret; a
 * checkout link sent to someone else to pay leaves its creator without the
 * redirectToken. Either way the key can't be taken by a third party.
 */
export async function createCheckoutSession(amountUsd, successUrl, cancelUrl) {
  if (!Number.isFinite(amountUsd) || amountUsd < config.billing.minTopupUsd) {
    throw new Error(`amountUsd must be a number >= ${config.billing.minTopupUsd}`);
  }
  if (!isAllowedRedirectUrl(successUrl) || !isAllowedRedirectUrl(cancelUrl)) {
    throw new Error('successUrl/cancelUrl must be https on an explicitly allowed origin (ALLOWED_ORIGINS, not *)');
  }

  const accountId = generateAccountId();
  const claimSecret = randomBytes(32).toString('hex');
  const redirectToken = randomBytes(32).toString('hex');

  const session = await getStripe().checkout.sessions.create({
    mode: 'payment',
    line_items: [
      {
        price_data: {
          currency: 'usd',
          product_data: { name: 'Arbiter API credit' },
          unit_amount: Math.round(amountUsd * 100),
        },
        quantity: 1,
      },
    ],
    metadata: { accountId },
    success_url: withRedirectParams(successUrl, redirectToken),
    cancel_url: cancelUrl,
  });

  // The account itself is only created durably when a key is claimed, so an
  // abandoned checkout leaves nothing behind once this record expires.
  await store.set(
    `apikey-claim:${session.id}`,
    { accountId, claimHash: hashApiKey(claimSecret), redirectHash: hashApiKey(redirectToken) },
    CLAIM_TTL_MS,
  );
  return { checkoutUrl: session.url, sessionId: session.id, claimSecret };
}

const NOT_CLAIMABLE = 'no claimable key for this session (wrong secret, expired, or already claimed)';

/**
 * One-time exchange of (session id, claimSecret, redirectToken) for the
 * account's API key, only after Stripe reports the session paid. A short
 * lock serializes concurrent claims; the claim record is deleted only after
 * the key is durably stored, so a crash mid-claim leaves it retryable
 * rather than locking a paid customer out.
 */
export async function claimApiKey(sessionId, claimSecret, redirectToken) {
  if (
    typeof sessionId !== 'string' ||
    !/^cs_[A-Za-z0-9_]+$/.test(sessionId) ||
    typeof claimSecret !== 'string' ||
    typeof redirectToken !== 'string'
  ) {
    throw new BillingClaimError(400, 'sessionId, claimSecret and redirectToken are required');
  }
  const claim = await store.get(`apikey-claim:${sessionId}`);
  if (
    !claim ||
    !timingSafeEqualHex(claim.claimHash, hashApiKey(claimSecret)) ||
    !timingSafeEqualHex(claim.redirectHash, hashApiKey(redirectToken))
  ) {
    throw new BillingClaimError(404, NOT_CLAIMABLE);
  }

  const session = await getStripe().checkout.sessions.retrieve(sessionId);
  if (session.payment_status !== 'paid' || session.metadata?.accountId !== claim.accountId) {
    throw new BillingClaimError(409, 'payment not completed yet — retry after checkout finishes');
  }

  const lockKey = `apikey-claim-lock:${sessionId}`;
  if (!(await store.setNX(lockKey, 1, CLAIM_LOCK_MS))) {
    throw new BillingClaimError(409, 'a claim for this session is already in progress — retry shortly');
  }
  try {
    // Re-check under the lock: a concurrent claim may have just finished.
    if (!(await store.get(`apikey-claim:${sessionId}`))) throw new BillingClaimError(404, NOT_CLAIMABLE);
    const rawKey = generateApiKey();
    await store.set(`account:${claim.accountId}`, { createdAt: Date.now() });
    await store.set(`apikey:${hashApiKey(rawKey)}`, { accountId: claim.accountId });
    await store.delete(`apikey-claim:${sessionId}`); // single use, only once the key exists
    return { apiKey: rawKey, accountId: claim.accountId };
  } finally {
    await store.delete(lockKey).catch(() => {});
  }
}

export class BillingClaimError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function timingSafeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Verifies the Stripe signature (constructEvent throws on a bad/missing
 * one — the route handler turns that into a 400) and, for a completed
 * checkout, credits the account. Idempotent per Stripe event id via
 * store.setNX, since Stripe retries webhook delivery on anything but a 2xx
 * response — without this, a retried delivery would double-credit the same
 * payment.
 */
export async function handleStripeWebhook(rawBody, signature) {
  const event = getStripe().webhooks.constructEvent(rawBody, signature, config.billing.stripeWebhookSecret);
  // async_payment_succeeded is how delayed methods (bank debits) report the
  // money actually arriving after an unpaid 'completed' event.
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return;

  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const isNew = await store.setNX(`stripe-event:${event.id}`, 1, THIRTY_DAYS_MS);
  if (!isNew) return;

  const session = event.data.object;
  // checkout.session.completed also fires for async payment methods while
  // the payment is still pending; only credit money that has arrived.
  if (session.payment_status !== 'paid') {
    logger.warn({ eventId: event.id, paymentStatus: session.payment_status }, 'stripe checkout completed but not paid; not crediting');
    return;
  }
  const accountId = session.metadata?.accountId;
  if (!accountId) {
    logger.error({ eventId: event.id }, 'stripe checkout.session.completed missing accountId metadata');
    return;
  }

  // amount_total is USD cents (integer, no float involved). stroopsPerCent
  // is exact (10_000_000n / 100n = 100_000n) at USDC's 7-decimal
  // convention, so this conversion never loses a fraction of a cent.
  const stroopsPerCent = config.billing.usdToStroops / 100n;
  const amountStroops = BigInt(session.amount_total) * stroopsPerCent;
  await store.incrBy(`credit:${accountId}`, Number(amountStroops));
}
