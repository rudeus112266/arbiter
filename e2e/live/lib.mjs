/** Shared by the live testnet tests: a small client for the public API. Refuses anything but testnet. */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { retryRead } from '../../app/src/retryRead.js';

const sdk = createRequire(new URL('../../demo-agent/package.json', import.meta.url))('@stellar/stellar-sdk');
export const { Keypair, TransactionBuilder, Contract, Address, nativeToScVal, rpc, Horizon } = sdk;
const BASE = process.env.BACKEND_URL || 'http://localhost:4000';
const soroban = new rpc.Server(process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org');
const horizon = new Horizon.Server(process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
export const step = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

export async function api(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
export function ok(r, status, what) {
  assert.equal(r.status, status, `${what}: got ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export const cfg = ok(await api('GET', '/config'), 200, 'config');
assert.equal(cfg.network, 'Test SDF Network ; September 2015', 'refusing to run: not testnet');
assert.ok(cfg.faucet?.enabled, 'the faucet must be enabled for this test');

const sign = (xdr, kp) => {
  const tx = TransactionBuilder.fromXDR(xdr, cfg.network);
  tx.sign(kp);
  return tx.toXDR();
};
export async function call(kp, method, ...args) {
  const account = await retryRead(() => soroban.getAccount(kp.publicKey()));
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: cfg.network })
    .addOperation(new Contract(cfg.contractId).call(method, ...args)).setTimeout(60).build();
  return sign((await retryRead(() => soroban.prepareTransaction(tx))).toXDR(), kp);
}
export const addr = (a) => new Address(a).toScVal();
export const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
export const i128 = (v) => nativeToScVal(BigInt(v), { type: 'i128' });
export async function usdc(address) {
  const a = await horizon.loadAccount(address);
  return Number(a.balances.find((b) => b.asset_code === cfg.usdc.code && b.asset_issuer === cfg.usdc.issuer)?.balance ?? NaN);
}

export async function onboard(kp, name) {
  for (let i = 1; i <= 5; i += 1) {
    const { xdr } = ok(await api('POST', '/sponsor/onboard/build', { address: kp.publicKey() }), 200, `${name} build`);
    const r = await api('POST', '/sponsor/onboard/submit', { xdr: sign(xdr, kp) });
    if (r.status === 200) return step(`${name} onboarded (attempt ${i})`);
    assert.ok(r.status === 409 && r.body.retryable, `${name} submit: ${r.status} ${JSON.stringify(r.body)}`);
    await sleep(500 + Math.random() * 3000);
  }
  throw new Error(`${name}: could not onboard in 5 attempts`);
}
export async function login(kp, kind) {
  const p = `/${kind}/${kp.publicKey()}/session`;
  const { xdr } = ok(await api('POST', `${p}/challenge`), 200, 'challenge');
  return ok(await api('POST', p, { signedXdr: sign(xdr, kp) }), 200, 'session').token;
}
/** Opens the dispatch stream and answers every question with `answer`. */
export async function goOnline(kp, token, answer) {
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
export async function paidAsk(payer, question, tier) {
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
  let told = false;
  for (let i = 0; i < 220; i += 1) {
    const job = await api('GET', `/oracle/${q.questionId}`);
    // A refund the network lost is finished by the server's recovery sweep.
    const unfinished = ['refund_pending_timeout', 'settlement_unconfirmed'].includes(job.body.outcome);
    if (job.body.status === 'settled' && !unfinished) return { ...job.body, price: Number(q.amount) };
    if (unfinished && !told) { step(`${job.body.outcome}: waiting for the recovery sweep`); told = true; }
    await sleep(1500);
  }
  throw new Error(`question ${q.questionId} did not settle`);
}

