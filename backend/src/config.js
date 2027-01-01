import 'dotenv/config';
import { randomBytes } from 'node:crypto';

function num(v, d) {
  return v === undefined || v === '' ? d : Number(v);
}

// Falls back to a random per-process secret if unset — sessions won't
// survive a restart in that mode (consistent with every other piece of
// default in-memory state in this system), but it's still real HMAC
// protection, not a hardcoded/guessable value. Set SESSION_SECRET
// explicitly for anything beyond local dev.
let sessionSecretFallbackWarned = false;
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!sessionSecretFallbackWarned) {
    console.warn('[config] SESSION_SECRET not set — generating a random per-process secret (worker sessions will not survive a restart)');
    sessionSecretFallbackWarned = true;
  }
  return randomBytes(32).toString('hex');
}
const SESSION_SECRET = sessionSecret();

export const config = Object.freeze({
  port: num(process.env.PORT, 4000),
  horizonUrl: process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org',
  networkPassphrase: process.env.NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015',

  usdc: Object.freeze({
    sacId: process.env.USDC_SAC_ID || '',
    code: process.env.USDC_ASSET_CODE || 'USDC',
    issuer: process.env.USDC_ASSET_ISSUER || 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  }),

  contractId: process.env.ORACLE_CONTRACT_ID || '',
  platformSecret: process.env.PLATFORM_SECRET || '',
  platformAddress: process.env.PLATFORM_ADDRESS || '',

  // Must match the timeout_ledgers the contract was actually initialize()'d
  // with — this copy is for display/UX only (e.g. "auto-refund available
  // after ledger N"); the contract enforces its own stored value regardless.
  timeoutLedgers: num(process.env.TIMEOUT_LEDGERS, 100),

  // Pause between re-reads of a question's on-chain status when a
  // settlement transaction's own result was lost (see oracle.js).
  settlementRecheckMs: num(process.env.SETTLEMENT_RECHECK_MS, 3_000),

  // On SIGTERM, how long to let questions being settled finish.
  shutdownGraceMs: num(process.env.SHUTDOWN_GRACE_MS, 25_000),

  // The most network fee paid for one relayed call (sponsor.js). 1 XLM.
  maxRelayFeeStroops: num(process.env.MAX_RELAY_FEE_STROOPS, 10_000_000),

  // Sponsored wallet setups per UTC day (sponsor.js); each locks up to 1.5 XLM.
  onboardDailyMax: num(process.env.ONBOARD_DAILY_MAX, 200),

  minConfidence: num(process.env.MIN_CONFIDENCE, 0.6),

  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5',

  pendingQuestionTtlMs: num(process.env.PENDING_QUESTION_TTL_MS, 600_000),
  jobResultTtlMs: num(process.env.JOB_RESULT_TTL_MS, 3_600_000),

  redisUrl: process.env.REDIS_URL || '',

  // Comma-separated list of allowed CORS origins, e.g.
  // "https://app.example.com,https://demo.example.com". Defaults to '*'
  // (wide open) for local dev — lock this down for any real deployment.
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),

  // Worker ids that aren't Stellar addresses (e.g. "w1") skip session auth
  // entirely, so they're refused unless this is explicitly on — local
  // demos and the worker simulator only, never a real deployment.
  allowAnonymousWorkers: process.env.ALLOW_ANONYMOUS_WORKERS === 'true',

  // Number of reverse-proxy hops in front of the app (Railway, Fly, Render:
  // 1). Unset = 0 = trust none. Without it, every visitor behind the proxy
  // has the proxy's IP and they all share one rate-limit bucket. Never set
  // it higher than the real hop count: X-Forwarded-For is client-supplied.
  // The keyless demo is meant to sit behind one hosting proxy, so it defaults
  // to 1; an explicit TRUST_PROXY (including 0) always wins.
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY || (parseDemoOnly(process.env.DEMO_ONLY) ? '1' : '')),

  // Serve only the free sandbox routes (see demoOnly.js).
  demoOnly: parseDemoOnly(process.env.DEMO_ONLY),

  // 'json' for real deployments (log aggregators parse JSON lines
  // directly); anything else pretty-prints for local dev readability. Pretty
  // runs in a worker thread that can keep a finished process from exiting,
  // so production and the test script use json.
  logFormat: process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'json' : 'pretty'),
  logLevel: process.env.LOG_LEVEL || 'info',

  maxQuestionLength: num(process.env.MAX_QUESTION_LENGTH, 2000),
  maxAnswerLength: num(process.env.MAX_ANSWER_LENGTH, 2000),

  worker: Object.freeze({
    rateLimitMaxConnections: num(process.env.WORKER_RATE_LIMIT_MAX_CONNECTIONS, 5),
    rateLimitWindowMs: num(process.env.WORKER_RATE_LIMIT_WINDOW_MS, 60_000),
    minAnswersBeforeReputationGate: num(process.env.WORKER_MIN_ANSWERS_BEFORE_REPUTATION_GATE, 5),
    minMatchRatio: num(process.env.WORKER_MIN_MATCH_RATIO, 0.2),
    // Once a worker crosses minAnswersBeforeReputationGate (has real accrued
    // earnings/reputation on the line), they must maintain at least this much
    // on-chain stake to keep receiving new questions — closes the "unstake to
    // zero, then misbehave for free" gap found pressure-testing the netting
    // engine. Past Owed earnings are never touched by this; it only gates
    // future dispatch eligibility. 0 (default) preserves today's behavior.
    minStakeStroops: BigInt(process.env.WORKER_MIN_STAKE_STROOPS || '0'),
  }),

  // Every one of these endpoints either costs the platform a real network
  // fee per call (/sponsor/*) or writes unbounded state (/oracle), so all
  // get a per-IP rate limit, not just the SSE connection endpoint.
  rateLimits: Object.freeze({
    oracle: Object.freeze({
      max: num(process.env.ORACLE_RATE_LIMIT_MAX, 20),
      windowMs: num(process.env.ORACLE_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    sponsor: Object.freeze({
      max: num(process.env.SPONSOR_RATE_LIMIT_MAX, 10),
      windowMs: num(process.env.SPONSOR_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    answer: Object.freeze({
      max: num(process.env.ANSWER_RATE_LIMIT_MAX, 60),
      windowMs: num(process.env.ANSWER_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    // Routes anyone can call that read the chain through our RPC provider,
    // which settlements depend on too.
    read: Object.freeze({
      max: num(process.env.READ_RATE_LIMIT_MAX, 120),
      windowMs: num(process.env.READ_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    // Sandbox mode is free (no real payment), so it needs its own — more
    // generous, but still real — limit rather than sharing the paid-flow
    // 'oracle' bucket, and rather than being unlimited.
    sandbox: Object.freeze({
      max: num(process.env.SANDBOX_RATE_LIMIT_MAX, 30),
      windowMs: num(process.env.SANDBOX_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    claims: Object.freeze({
      max: num(process.env.CLAIMS_RATE_LIMIT_MAX, 20),
      windowMs: num(process.env.CLAIMS_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    // One paste can open 12 judgments, and the archive limits this server to
    // 1,000 requests in five minutes: no visitor may use most of that.
    uk: Object.freeze({
      max: num(process.env.UK_RATE_LIMIT_MAX, 10),
      windowMs: num(process.env.UK_RATE_LIMIT_WINDOW_MS, 5 * 60_000),
    }),
    push: Object.freeze({
      max: num(process.env.PUSH_RATE_LIMIT_MAX, 10),
      windowMs: num(process.env.PUSH_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
    faucet: Object.freeze({
      max: num(process.env.FAUCET_RATE_LIMIT_MAX, 10),
      windowMs: num(process.env.FAUCET_RATE_LIMIT_WINDOW_MS, 60 * 60 * 1000),
    }),
    billing: Object.freeze({
      max: num(process.env.BILLING_RATE_LIMIT_MAX, 10),
      windowMs: num(process.env.BILLING_RATE_LIMIT_WINDOW_MS, 60_000),
    }),
  }),

  // Free test USDC for new users (faucet.js). FAUCET_ENABLED alone is not
  // enough: see faucetAllowed() for the conditions that keep it off mainnet.
  faucet: Object.freeze({
    enabled: process.env.FAUCET_ENABLED === 'true',
    amountStroops: parseFaucetAmount(process.env.FAUCET_AMOUNT_USDC),
    dailyMax: num(process.env.FAUCET_DAILY_MAX, 200),
  }),

  // The page shown at /. The worker app stays at /index.html.
  homePage: /^[a-z]+\.html$/.test(process.env.HOME_PAGE || '') ? process.env.HOME_PAGE : 'index.html',

  // The payout behind a backed citation (covers.js). Test money only: the
  // server refuses to start with this on for any network but testnet.
  cover: Object.freeze({
    enabled: process.env.COVER_ENABLED === 'true',
    contractId: process.env.COVER_CONTRACT_ID || '',
  }),

  // Published US court opinions (caselaw.js).
  ukCases: Object.freeze({
    archiveUrl: process.env.UK_ARCHIVE_URL || 'https://caselaw.nationalarchives.gov.uk',
    tribunalUrl: process.env.UK_TRIBUNAL_URL || 'https://tribunalsdecisions.service.gov.uk',
  }),
  caselaw: Object.freeze({ baseUrl: process.env.CASELAW_BASE_URL || 'https://static.case.law' }),

  vapid: Object.freeze({
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
  }),

  push: Object.freeze({
    // Push notifications supplement, never replace, the SSE dispatch
    // channel — they're for workers who aren't currently connected. A
    // push round-trip (deliver -> notice -> tap -> app loads) realistically
    // takes several seconds, so notifying for a very short quorum window
    // (e.g. the 'express' tier's 12s) would routinely arrive after the
    // window already closed. Below this threshold, skip push entirely
    // rather than notify workers for an opportunity they can't act on.
    minTimeoutForPushMs: num(process.env.PUSH_MIN_TIMEOUT_MS, 20_000),
  }),

  session: Object.freeze({
    secret: SESSION_SECRET,
    // How long a worker's session (proven once via a signed challenge
    // transaction) stays valid before they'd need to re-authenticate.
    ttlMs: num(process.env.WORKER_SESSION_TTL_MS, 12 * 60 * 60 * 1000),
  }),

  // Single shared operator secret for the /admin/* console — this codebase
  // has no user-account system anywhere, so a bearer token is consistent
  // with everything else here. Multi-operator auth is a real follow-up,
  // not something to invent ahead of need.
  admin: Object.freeze({
    token: process.env.ADMIN_TOKEN || '',
  }),

  // Home domain of the SEP-24/SEP-12 anchor Arbiter integrates with for
  // fiat rails (bank deposit/withdraw, KYC status). Arbiter is a CLIENT of
  // this anchor's stellar.toml — it never stores PII or bank details
  // itself. Unset disables the /anchor/* routes entirely.
  anchor: Object.freeze({
    homeDomain: process.env.ANCHOR_HOME_DOMAIN || '',
  }),

  // The non-crypto onramp (see billing.js): API-key customers pay in fiat
  // via Stripe and are settled on-chain from ONE pooled balance under this
  // dedicated identity — deliberately separate from platformSecret/
  // platformAddress above (which already collects platform fee revenue via
  // resolve()/refund()), so customer float and fee revenue never commingle
  // in one account. Unset disables the /billing/* routes and the API-key
  // branch of POST /oracle entirely (same fail-closed-if-unconfigured
  // posture as admin.token above).
  billing: Object.freeze({
    stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    fiatPoolSecret: process.env.FIAT_POOL_SECRET || '',
    fiatPoolAddress: process.env.FIAT_POOL_ADDRESS || '',
    // 1 USD = 1 USDC face value, at USDC's existing 7-decimal stroop
    // convention (see pricing.js's stroopsToUsdc) — the simplest possible
    // conversion for v1. Stripe's own processing fee is absorbed by the
    // platform, not passed through to the credited balance; revisit if
    // margin matters before volume does.
    usdToStroops: 10_000_000n,
    minTopupUsd: num(process.env.MIN_TOPUP_USD, 10),
  }),
});

export function parseTrustProxy(raw) {
  if (raw === undefined || String(raw).trim() === '') return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    throw new Error(`TRUST_PROXY must be a whole number of proxy hops (0-5), got "${raw}"`);
  }
  return n;
}

export function parseFaucetAmount(raw) {
  const text = raw === undefined || String(raw).trim() === '' ? '5' : String(raw).trim();
  const match = /^(\d{1,4})(?:\.(\d{1,7}))?$/.exec(text);
  const stroops = match ? BigInt(match[1]) * 10_000_000n + BigInt((match[2] || '').padEnd(7, '0')) : 0n;
  if (stroops <= 0n || stroops > 1_000n * 10_000_000n) {
    throw new Error(`FAUCET_AMOUNT_USDC must be a plain amount above 0 and at most 1000, got "${raw}"`);
  }
  return stroops;
}

// Refuses anything ambiguous: reading a typo as "off" would start the full
// payment server where the operator asked for the demo.
export function parseDemoOnly(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === '' || v === 'false' || v === '0') return false;
  throw new Error(`DEMO_ONLY must be true or false, got "${raw}"`);
}
