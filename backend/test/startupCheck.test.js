import './helpers/chainEnv.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';
import { reviewConfig } from '../src/startupCheck.js';

const key = Keypair.random();
const G = key.publicKey();
const full = {
  demoOnly: false, networkPassphrase: Networks.TESTNET, platformSecret: key.secret(), platformAddress: G, contractId: 'C', redisUrl: 'redis://x',
  usdc: { sacId: 'C', issuer: G }, anthropicApiKey: 'k', vapid: { publicKey: 'a', privateKey: 'b' }, admin: { token: 't' }, anchor: { homeDomain: 'a.example' },
  billing: { stripeSecretKey: 's', stripeWebhookSecret: 'w', fiatPoolAddress: 'G' }, faucet: { enabled: true }, cover: { enabled: true, contractId: StrKey.encodeContract(Buffer.alloc(32, 8)) }, allowedOrigins: ['https://a.example'], trustProxy: 1, allowAnonymousWorkers: false,
};
const prod = { NODE_ENV: 'production', SESSION_SECRET: 's' };

test('a complete production configuration has nothing to report', () => {
  assert.deepEqual(reviewConfig(full, prod), { fatal: [], problems: [], off: [] });
});

test('a missing session secret is fatal only in production, and not for a demo', () => {
  assert.equal(reviewConfig(full, { NODE_ENV: 'production' }).fatal.length, 1);
  assert.equal(reviewConfig(full, {}).fatal.length, 0);
  assert.equal(reviewConfig({ ...full, demoOnly: true }, { NODE_ENV: 'production' }).fatal.length, 0);
});

test('cover on any network but testnet stops the server, even a demo', () => {
  for (const extra of [{}, { demoOnly: true }]) {
    const { fatal } = reviewConfig({ ...full, ...extra, networkPassphrase: Networks.PUBLIC }, {});
    assert.equal(fatal.length, 1);
    assert.match(fatal[0], /testnet only/);
  }
  assert.deepEqual(reviewConfig({ ...full, networkPassphrase: Networks.PUBLIC, cover: { enabled: false } }, {}).fatal, []);
});

test('each missing piece is named', () => {
  const has = (list, re) => assert.ok(list.some((line) => re.test(line)), `${re} in ${JSON.stringify(list)}`);
  has(reviewConfig({ ...full, contractId: '', platformSecret: '' }, prod).off, /paid questions.*PLATFORM_SECRET, ORACLE_CONTRACT_ID/);
  has(reviewConfig({ ...full, anthropicApiKey: '' }, prod).off, /instant tier/);
  has(reviewConfig({ ...full, faucet: { enabled: false } }, prod).off, /faucet/);
  has(reviewConfig({ ...full, cover: { enabled: false } }, prod).off, /payout behind/);
  has(reviewConfig({ ...full, cover: { enabled: true, contractId: '' } }, prod).problems, /COVER_CONTRACT_ID/);
  has(reviewConfig({ ...full, redisUrl: '' }, {}).problems, /forgets which citations are covered/);
  has(reviewConfig({ ...full, admin: { token: '' } }, {}).problems, /nobody can judge/);
  has(reviewConfig({ ...full, platformAddress: Keypair.random().publicKey() }, prod).problems, /not the address of PLATFORM_SECRET/);
  has(reviewConfig({ ...full, platformSecret: 'garbage' }, prod).problems, /not a valid/);
  has(reviewConfig({ ...full, networkPassphrase: Networks.PUBLIC }, prod).problems, /FAUCET_ENABLED=true is ignored/);
  has(reviewConfig({ ...full, redisUrl: '' }, prod).problems, /REDIS_URL/);
  has(reviewConfig({ ...full, trustProxy: 0 }, prod).problems, /TRUST_PROXY/);
  has(reviewConfig({ ...full, allowedOrigins: ['*'] }, prod).problems, /ALLOWED_ORIGINS/);
  has(reviewConfig({ ...full, allowAnonymousWorkers: true }, prod).problems, /ALLOW_ANONYMOUS_WORKERS/);
});

test('no secret value ever reaches the report', () => {
  const bad = { ...full, platformSecret: 'SUPERSECRET', platformAddress: G, faucet: { enabled: true }, usdc: { issuer: 'x' } };
  assert.doesNotMatch(JSON.stringify(reviewConfig(bad, prod)), /SUPERSECRET/);
  assert.ok(!JSON.stringify(reviewConfig({ ...full, platformAddress: 'x' }, prod)).includes(key.secret()));
});
