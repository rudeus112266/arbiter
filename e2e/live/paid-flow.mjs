/**
 * Live testnet proof of the whole product through the public API, with fresh
 * throwaway accounts and no XLM: onboard -> login -> faucet -> go online ->
 * paid ask -> three answers -> on-chain payout -> withdraw. Then the refund path.
 *
 *   BACKEND_URL=http://localhost:4000 node e2e/live/paid-flow.mjs
 *
 * Moves test money only: it refuses to run against anything but testnet.
 */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const sdk = createRequire(new URL('../../demo-agent/package.json', import.meta.url))('@stellar/stellar-sdk');
const { Keypair, TransactionBuilder, Contract, Address, nativeToScVal, rpc, Horizon } = sdk;
const BASE = process.env.BACKEND_URL || 'http://localhost:4000';
const soroban = new rpc.Server(process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org');
const horizon = new Horizon.Server(process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const step = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

async function api(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
function ok(r, status, what) {
  assert.equal(r.status, status, `${what}: got ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const cfg = ok(await api('GET', '/config'), 200, 'config');
assert.equal(cfg.network, 'Test SDF Network ; September 2015', 'refusing to run: not testnet');
assert.ok(cfg.faucet?.enabled, 'the faucet must be enabled for this test');

const sign = (xdr, kp) => {
  const tx = TransactionBuilder.fromXDR(xdr, cfg.network);
  tx.sign(kp);
  return tx.toXDR();
};
async function call(kp, method, ...args) {
  const account = await soroban.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: cfg.network })
    .addOperation(new Contract(cfg.contractId).call(method, ...args)).setTimeout(60).build();
  return sign((await soroban.prepareTransaction(tx)).toXDR(), kp);
}
const addr = (a) => new Address(a).toScVal();
const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
const i128 = (v) => nativeToScVal(BigInt(v), { type: 'i128' });
async function usdc(address) {
  const a = await horizon.loadAccount(address);
  return Number(a.balances.find((b) => b.asset_code === cfg.usdc.code && b.asset_issuer === cfg.usdc.issuer)?.balance ?? NaN);
}

async function onboard(kp, name) {
  for (let i = 1; i <= 5; i += 1) {
    const { xdr } = ok(await api('POST', '/sponsor/onboard/build', { address: kp.publicKey() }), 200, `${name} build`);
    const r = await api('POST', '/sponsor/onboard/submit', { xdr: sign(xdr, kp) });
    if (r.status === 200) return step(`${name} onboarded (attempt ${i})`);
    assert.ok(r.status === 409 && r.body.retryable, `${name} submit: ${r.status} ${JSON.stringify(r.body)}`);
    await sleep(500 + Math.random() * 3000);
  }
  throw new Error(`${name}: could not onboard in 5 attempts`);
}
async function login(kp, kind) {
  const p = `/${kind}/${kp.publicKey()}/session`;
  const { xdr } = ok(await api('POST', `${p}/challenge`), 200, 'challenge');
  return ok(await api('POST', p, { signedXdr: sign(xdr, kp) }), 200, 'session').token;
}
/** Opens the dispatch stream and answers every question with `answer`. */
async function goOnline(kp, token, answer) {
  const ctl = new AbortController();
  const res = await fetch(`${BASE}/app/events?${new URLSearchParams({ worker: kp.publicKey(), token })}`, { signal: ctl.signal });
  assert.equal(res.status, 200, 'dispatch stream');
  (async () => {
    let buf = '';
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString();
      const events = buf.split('\n\n');
      buf = events.pop();
      for (const e of events.filter((x) => x.startsWith('event: question'))) {
        const { questionId } = JSON.parse(e.split('data: ')[1]);
        const r = await api('POST', '/app/answer', { questionId, workerId: kp.publicKey(), answer, token });
        if (r.status !== 200) step(`answer refused: ${r.status} ${JSON.stringify(r.body)}`);
      }
    }
  })().catch(() => {});
  return () => ctl.abort();
}
async function paidAsk(payer, question, tier) {
  const q = ok(await api('POST', '/oracle', { question, tier }), 402, 'quote');
  const xdr = await call(payer, 'submit', addr(payer.publicKey()), u64(q.questionId), i128(q.amountStroops));
  const { hash } = ok(await api('POST', '/sponsor/pay', { xdr, payerAddress: payer.publicKey(), questionId: q.questionId }), 200, 'pay');
  const headers = { 'X-Question-Id': q.questionId, 'X-Payment-Tx': hash };
  let started;
  for (let i = 0; i < 6; i += 1) {
    started = await api('POST', '/oracle', { question }, headers);
    if (started.status !== 402) break;
    await sleep(2500);
  }
  ok(started, 202, 'start');
  ok(await api('POST', '/oracle', { question }, headers), 202, 'double submit is harmless');
  for (let i = 0; i < 70; i += 1) {
    const job = await api('GET', `/oracle/${q.questionId}`);
    if (job.body.status === 'settled') return { ...job.body, price: Number(q.amount) };
    await sleep(1500);
  }
  throw new Error(`question ${q.questionId} did not settle`);
}

const stops = [];
try {
  const payer = Keypair.random();
  const workers = [Keypair.random(), Keypair.random(), Keypair.random()];

  // Two at the same moment on purpose: simultaneous signups share one platform sequence number.
  await Promise.all([onboard(payer, 'payer'), onboard(workers[0], 'worker 1')]);
  await onboard(workers[1], 'worker 2');
  await onboard(workers[2], 'worker 3');

  const payerToken = await login(payer, 'payers');
  const claim = { address: payer.publicKey(), token: payerToken };
  const claims = await Promise.all([api('POST', '/sponsor/faucet', claim), api('POST', '/sponsor/faucet', claim)]);
  assert.deepEqual(claims.map((c) => c.status).sort(), [200, 409], `double claim pays once: ${JSON.stringify(claims)}`);
  const funded = await usdc(payer.publicKey());
  assert.equal(funded, Number(cfg.faucet.amount));
  assert.equal((await api('POST', '/sponsor/faucet', { ...claim, token: 'bad' })).status, 401, 'faucet needs a session');
  step(`payer holds ${funded} test USDC, double claim refused`);

  for (const w of workers) stops.push(await goOnline(w, await login(w, 'workers'), 'Four'));
  step('three workers online');

  const job = await paidAsk(payer, 'What is two plus two? One word.', 'standard');
  assert.equal(job.outcome, 'resolved', JSON.stringify(job));
  assert.equal(job.matchingWorkers.length, 3);
  step(`resolved "${job.answer}" for ${job.price} USDC, payout ${job.payoutTx}`);
  assert.ok(Math.abs(funded - job.price - await usdc(payer.publicKey())) < 1e-7, 'payer charged exactly the quote');

  const w = workers[0];
  const { owedStroops } = ok(await api('GET', `/workers/${w.publicKey()}/owed`), 200, 'owed');
  assert.ok(BigInt(owedStroops) > 0n, 'worker was credited');
  const wx = await call(w, 'withdraw', addr(w.publicKey()), i128(owedStroops));
  ok(await api('POST', '/sponsor/withdraw', { xdr: wx, workerAddress: w.publicKey(), amountStroops: owedStroops }), 200, 'withdraw');
  assert.ok(Math.abs(await usdc(w.publicKey()) - Number(owedStroops) / 1e7) < 1e-7, 'withdrawn to the wallet');
  step(`worker 1 withdrew ${Number(owedStroops) / 1e7} USDC`);

  // One answer out of the two an express question needs must refund, not pay.
  stops.splice(0, 2).forEach((stop) => stop());
  await sleep(1000);
  const before = await usdc(payer.publicKey());
  const thin = await paidAsk(payer, 'Only one person will answer this.', 'express');
  assert.equal(thin.outcome, 'refunded', `one answer must not count as a quorum: ${JSON.stringify(thin)}`);
  assert.equal(await usdc(payer.publicKey()), before, 'refunded in full');
  step(`refunded in full: ${thin.reason}`);
  console.log('LIVE FLOW PASSED');
} finally {
  stops.forEach((stop) => stop());
}
