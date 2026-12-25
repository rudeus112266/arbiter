import './helpers/billing-test-env.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import {
  reserveCredit,
  settleReservation,
  getCreditBalanceStroops,
  handleStripeWebhook,
  isAllowedRedirectUrl,
  createCheckoutSession,
  claimApiKey,
  setStripeClientForTests,
} from '../src/billing.js';
import { resolveApiKey } from '../src/apiKeyAuth.js';
import { store } from '../src/store.js';
import { config } from '../src/config.js';

/** config.allowedOrigins is an array nested inside a frozen config object
 * — Object.freeze is shallow, so the array's own contents are still
 * mutable, which is how these tests exercise both the wide-open default
 * and a restricted allowlist without needing a second process/env. */
function withAllowedOrigins(origins, fn) {
  const original = [...config.allowedOrigins];
  config.allowedOrigins.length = 0;
  config.allowedOrigins.push(...origins);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      config.allowedOrigins.length = 0;
      config.allowedOrigins.push(...original);
    });
}

function uniqueId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Builds a real, validly-signed Stripe webhook payload/header pair fully
// offline — Stripe.webhooks.generateTestHeaderString is a documented,
// no-network-call test utility (it does the exact same local HMAC signing
// constructEvent() later verifies), so this exercises the real signature
// verification path end to end without a live Stripe account.
function signedEvent(eventBody) {
  const payload = JSON.stringify(eventBody);
  const header = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: config.billing.stripeWebhookSecret,
  });
  return { payload, header };
}

function checkoutCompletedEvent({ eventId, accountId, amountCents }) {
  return {
    id: eventId,
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_1', amount_total: amountCents, payment_status: 'paid', metadata: { accountId } } },
  };
}

test('reserveCredit refuses to reserve more than the balance covers', async () => {
  const accountId = uniqueId('acct');
  assert.equal(await reserveCredit(accountId, 1_000_000), false);
});

test('reserve -> settle refunds the unused difference (surge estimate vs actual)', async () => {
  const accountId = uniqueId('acct');
  const { payload, header } = signedEvent(checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId, amountCents: 1000 }));
  await handleStripeWebhook(payload, header); // credits 1000 cents = 100_000_000 stroops

  const reserved = await reserveCredit(accountId, 50_000_000); // worst-case ceiling
  assert.equal(reserved, true);
  await settleReservation(accountId, 50_000_000, 30_000_000); // actual price was lower

  // 100_000_000 - 50_000_000 (reserved) + (50_000_000 - 30_000_000) (refund) = 70_000_000
  assert.equal(await getCreditBalanceStroops(accountId), 70_000_000);
});

test('settleReservation with actual=0 refunds the reservation in full (charge failed entirely)', async () => {
  const accountId = uniqueId('acct');
  const { payload, header } = signedEvent(checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId, amountCents: 1000 }));
  await handleStripeWebhook(payload, header);

  await reserveCredit(accountId, 40_000_000);
  await settleReservation(accountId, 40_000_000, 0);

  assert.equal(await getCreditBalanceStroops(accountId), 100_000_000); // fully back to where it started
});

test('handleStripeWebhook rejects a payload with a bad signature', async () => {
  const { payload } = signedEvent(checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId: uniqueId('acct'), amountCents: 1000 }));
  await assert.rejects(() => handleStripeWebhook(payload, 't=1,v1=not-a-real-signature'));
});

test('handleStripeWebhook credits USD cents at the documented 1:1 USDC rate', async () => {
  const accountId = uniqueId('acct');
  const { payload, header } = signedEvent(checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId, amountCents: 2500 })); // $25.00
  await handleStripeWebhook(payload, header);

  assert.equal(await getCreditBalanceStroops(accountId), 250_000_000); // 25 * 10_000_000
});

test('handleStripeWebhook is idempotent per Stripe event id (a retried delivery does not double-credit)', async () => {
  const accountId = uniqueId('acct');
  const eventId = uniqueId('evt');
  const { payload, header } = signedEvent(checkoutCompletedEvent({ eventId, accountId, amountCents: 1000 }));

  await handleStripeWebhook(payload, header);
  await handleStripeWebhook(payload, header); // simulated Stripe retry, same event id

  assert.equal(await getCreditBalanceStroops(accountId), 100_000_000); // credited once, not twice
});

test('handleStripeWebhook ignores event types other than checkout.session.completed', async () => {
  const accountId = uniqueId('acct');
  const { payload, header } = signedEvent({
    id: uniqueId('evt'),
    type: 'payment_intent.created',
    data: { object: { id: 'pi_test', amount_total: 1000, metadata: { accountId } } },
  });
  await handleStripeWebhook(payload, header);

  assert.equal(await getCreditBalanceStroops(accountId), 0);
});

// Regression coverage: successUrl/cancelUrl used to be passed straight
// through to Stripe with the freshly-minted API key appended to
// successUrl's query string, with no origin check at all — any caller
// could point successUrl at a domain they control and have Stripe hand
// the key straight to them once a real payer completed checkout.

test('isAllowedRedirectUrl refuses every redirect when ALLOWED_ORIGINS is wide open (the dev default)', () =>
  withAllowedOrigins(['*'], () => {
    assert.equal(isAllowedRedirectUrl('https://anything.example.com/success'), false);
  }));

test('isAllowedRedirectUrl refuses plain http except localhost', () =>
  withAllowedOrigins(['http://app.arbiter.example', 'http://localhost:5173'], () => {
    assert.equal(isAllowedRedirectUrl('http://app.arbiter.example/success'), false);
    assert.equal(isAllowedRedirectUrl('http://localhost:5173/success'), true);
  }));

test('createCheckoutSession refuses to start when ALLOWED_ORIGINS is *', () =>
  withAllowedOrigins(['*'], async () => {
    await assert.rejects(() => createCheckoutSession(20, 'https://a.example/s', 'https://a.example/c'), /allowed origin/);
  }));

test('isAllowedRedirectUrl restricts to the configured allowlist once one is set', () =>
  withAllowedOrigins(['https://app.arbiter.example'], () => {
    assert.equal(isAllowedRedirectUrl('https://app.arbiter.example/billing/success'), true);
    assert.equal(isAllowedRedirectUrl('https://attacker.example.com/steal'), false);
    assert.equal(isAllowedRedirectUrl('not-a-url'), false);
  }));

test('createCheckoutSession rejects a successUrl on a disallowed origin before any Stripe call', () =>
  withAllowedOrigins(['https://app.arbiter.example'], async () => {
    await assert.rejects(
      () => createCheckoutSession(20, 'https://attacker.example.com/steal?next=', 'https://app.arbiter.example/cancel'),
      /allowed origin/,
    );
  }));

test('createCheckoutSession rejects a disallowed cancelUrl too, not just successUrl', () =>
  withAllowedOrigins(['https://app.arbiter.example'], async () => {
    await assert.rejects(
      () => createCheckoutSession(20, 'https://app.arbiter.example/success', 'https://attacker.example.com/cancel'),
      /allowed origin/,
    );
  }));

// ---- claim flow: the API key never appears in any URL ----

function fakeStripe() {
  const sessions = new Map();
  let n = 0;
  return {
    sessions,
    webhooks: Stripe.webhooks,
    checkout: {
      sessions: {
        async create(params) {
          const id = `cs_test_fake${(n += 1)}_${Math.random().toString(36).slice(2)}`;
          const s = { id, url: `https://checkout.stripe.test/${id}`, payment_status: 'unpaid', ...params };
          sessions.set(id, s);
          return s;
        },
        async retrieve(id) {
          return sessions.get(id);
        },
      },
    },
  };
}

const redirectTokenOf = (fake, sessionId) => new URL(fake.sessions.get(sessionId).success_url.replace('{CHECKOUT_SESSION_ID}', 'x')).searchParams.get('claim');

function withFakeStripe(fn) {
  const fake = fakeStripe();
  setStripeClientForTests(fake);
  return withAllowedOrigins(['https://app.arbiter.example'], () => fn(fake)).finally(() => setStripeClientForTests(null));
}

test('checkout puts only the session id placeholder in success_url — no API key anywhere in the redirect', () =>
  withFakeStripe(async (fake) => {
    const r = await createCheckoutSession(20, 'https://app.arbiter.example/billing/success', 'https://app.arbiter.example/cancel');
    const sent = fake.sessions.get(r.sessionId);
    assert.match(sent.success_url, /^https:\/\/app\.arbiter\.example\/billing\/success\?session_id=\{CHECKOUT_SESSION_ID\}&claim=[0-9a-f]{64}$/);
    assert.ok(!sent.success_url.includes(r.claimSecret), 'claimSecret never goes in the redirect');
    assert.doesNotMatch(JSON.stringify(sent), /ak_live_/);
    assert.match(r.claimSecret, /^[0-9a-f]{64}$/);
    assert.equal(r.apiKey, undefined);
  }));

test('claimApiKey refuses before payment, then mints a working key exactly once', () =>
  withFakeStripe(async (fake) => {
    const r = await createCheckoutSession(20, 'https://app.arbiter.example/s', 'https://app.arbiter.example/c');
    const t = redirectTokenOf(fake, r.sessionId);
    await assert.rejects(() => claimApiKey(r.sessionId, r.claimSecret, t), (e) => e.status === 409);

    fake.sessions.get(r.sessionId).payment_status = 'paid';
    const { apiKey, accountId } = await claimApiKey(r.sessionId, r.claimSecret, t);
    assert.match(apiKey, /^ak_live_/);
    assert.equal(await resolveApiKey({ get: (h) => (h === 'authorization' ? `Bearer ${apiKey}` : undefined) }), accountId);

    await assert.rejects(() => claimApiKey(r.sessionId, r.claimSecret, t), (e) => e.status === 404, 'second claim refused');
  }));

test('someone holding only the redirect URL (session id + redirect token) cannot claim the key', () =>
  withFakeStripe(async (fake) => {
    const r = await createCheckoutSession(20, 'https://app.arbiter.example/s', 'https://app.arbiter.example/c');
    fake.sessions.get(r.sessionId).payment_status = 'paid';
    const t = redirectTokenOf(fake, r.sessionId);
    await assert.rejects(() => claimApiKey(r.sessionId, 'f'.repeat(64), t), (e) => e.status === 404);
    await assert.rejects(() => claimApiKey(r.sessionId, undefined, t), (e) => e.status === 400);
    await assert.rejects(() => claimApiKey('../../etc', r.claimSecret, t), (e) => e.status === 400);
    // The legitimate holder of both halves can still claim afterwards.
    assert.match((await claimApiKey(r.sessionId, r.claimSecret, t)).apiKey, /^ak_live_/);
  }));

test('whoever created a checkout link someone else paid cannot claim without the payer\'s redirect token', () =>
  withFakeStripe(async (fake) => {
    const r = await createCheckoutSession(500, 'https://app.arbiter.example/s', 'https://app.arbiter.example/c');
    fake.sessions.get(r.sessionId).payment_status = 'paid'; // victim paid
    await assert.rejects(() => claimApiKey(r.sessionId, r.claimSecret, 'a'.repeat(64)), (e) => e.status === 404);
    await assert.rejects(() => claimApiKey(r.sessionId, r.claimSecret, ''), (e) => e.status === 404);
  }));

test('a store failure while saving the key leaves the claim retryable (paid customer not locked out)', () =>
  withFakeStripe(async (fake) => {
    const r = await createCheckoutSession(20, 'https://app.arbiter.example/s', 'https://app.arbiter.example/c');
    fake.sessions.get(r.sessionId).payment_status = 'paid';
    const t = redirectTokenOf(fake, r.sessionId);
    const realSet = store.set.bind(store);
    store.set = async (key, ...rest) => {
      if (key.startsWith('apikey:')) throw new Error('redis down');
      return realSet(key, ...rest);
    };
    try {
      await assert.rejects(() => claimApiKey(r.sessionId, r.claimSecret, t), /redis down/);
    } finally {
      store.set = realSet;
    }
    assert.match((await claimApiKey(r.sessionId, r.claimSecret, t)).apiKey, /^ak_live_/);
  }));

test('an abandoned checkout creates no durable account record', () =>
  withFakeStripe(async () => {
    const r = await createCheckoutSession(20, 'https://app.arbiter.example/s', 'https://app.arbiter.example/c');
    const claim = await store.get(`apikey-claim:${r.sessionId}`);
    assert.equal(await store.get(`account:${claim.accountId}`), null);
  }));

test('handleStripeWebhook does not credit a completed-but-unpaid session, and credits on async_payment_succeeded', async () => {
  const accountId = uniqueId('acct');
  const unpaid = checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId, amountCents: 500 });
  unpaid.data.object.payment_status = 'unpaid';
  let { payload, header } = signedEvent(unpaid);
  await handleStripeWebhook(payload, header);
  assert.equal(await getCreditBalanceStroops(accountId), 0);

  const later = checkoutCompletedEvent({ eventId: uniqueId('evt'), accountId, amountCents: 500 });
  later.type = 'checkout.session.async_payment_succeeded';
  ({ payload, header } = signedEvent(later));
  await handleStripeWebhook(payload, header);
  assert.equal(await getCreditBalanceStroops(accountId), 500 * Number(config.billing.usdToStroops / 100n));
});
