import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';

function addressOf(secret) {
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    return null;
  }
}

/**
 * What this configuration means, worked out once at startup so a missing
 * variable is found in the log and not by a user. `fatal` stops the server;
 * `problems` are contradictions someone should fix; `off` lists features
 * that are simply not configured. Never includes a secret's value.
 */
export function reviewConfig(config, env = process.env) {
  const fatal = [];
  const problems = [];
  const off = [];
  const production = env.NODE_ENV === 'production';

  if (production && !env.SESSION_SECRET && !config.demoOnly) {
    fatal.push('SESSION_SECRET is not set. Every restart would log out all users, and replicas would reject each other\'s logins. Set it to the output of: openssl rand -hex 32');
  }
  if (config.cover.enabled && config.networkPassphrase !== Networks.TESTNET) {
    fatal.push('COVER_ENABLED=true works on Stellar testnet only: the payout is built for test money');
  }
  if (config.demoOnly) {
    return { fatal, problems, off: ['DEMO_ONLY=true: only the free sandbox is available, no payments, logins or workers'] };
  }

  const missing = [
    ['PLATFORM_SECRET', config.platformSecret], ['PLATFORM_ADDRESS', config.platformAddress],
    ['ORACLE_CONTRACT_ID', config.contractId], ['USDC_SAC_ID', config.usdc.sacId],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) off.push(`paid questions, onboarding and payouts (missing ${missing.join(', ')})`);

  if (config.platformSecret) {
    const signer = addressOf(config.platformSecret);
    if (!signer) problems.push('PLATFORM_SECRET is not a valid Stellar secret key');
    else if (config.platformAddress && signer !== config.platformAddress) problems.push('PLATFORM_ADDRESS is not the address of PLATFORM_SECRET');
  }

  if (!config.anthropicApiKey) off.push('the instant tier, and matching of differently worded answers (ANTHROPIC_API_KEY)');
  if (!config.vapid.publicKey || !config.vapid.privateKey) off.push('push notifications (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)');
  if (!config.admin.token) off.push('the admin console (ADMIN_TOKEN)');
  if (!config.anchor.homeDomain) off.push('bank withdrawals (ANCHOR_HOME_DOMAIN)');
  if (!config.billing.stripeSecretKey || !config.billing.stripeWebhookSecret || !config.billing.fiatPoolAddress) off.push('card payments (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, FIAT_POOL_ADDRESS)');

  if (!config.faucet.enabled) off.push('the test USDC faucet (FAUCET_ENABLED)');
  else if (config.networkPassphrase !== Networks.TESTNET || !config.platformAddress || config.usdc.issuer !== config.platformAddress) {
    problems.push('FAUCET_ENABLED=true is ignored: the faucet only works on testnet with USDC_ASSET_ISSUER equal to PLATFORM_ADDRESS');
  }

  if (!config.cover.enabled) off.push('the payout behind backed citations (COVER_ENABLED)');
  else {
    if (!StrKey.isValidContract(config.cover.contractId)) problems.push('COVER_ENABLED=true is ignored: COVER_CONTRACT_ID is not a contract address');
    if (!config.redisUrl) problems.push('COVER_ENABLED without REDIS_URL: a restart forgets which citations are covered, so hunters cannot see them. The money stays safe in the contract');
    if (!config.admin.token) problems.push('COVER_ENABLED without ADMIN_TOKEN: nobody can judge a challenge');
  }

  if (production) {
    if (!config.redisUrl) problems.push('REDIS_URL is not set: a restart forgets questions in progress, worker reputation and faucet claims');
    if (config.allowedOrigins.includes('*')) problems.push('ALLOWED_ORIGINS is "*": any website can call this API from its visitors\' browsers');
    if (config.trustProxy === 0) problems.push('TRUST_PROXY is not set: behind a hosting proxy all visitors would share one rate limit');
    if (config.allowAnonymousWorkers) problems.push('ALLOW_ANONYMOUS_WORKERS=true: anyone can answer paid questions without logging in');
  }
  return { fatal, problems, off };
}
