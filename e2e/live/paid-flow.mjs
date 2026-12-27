/**
 * Live testnet proof of the whole product through the public API, with fresh
 * throwaway accounts and no XLM: onboard -> login -> faucet -> go online ->
 * paid ask -> three answers -> on-chain payout -> withdraw. Then the refund path.
 *
 *   BACKEND_URL=http://localhost:4000 node e2e/live/paid-flow.mjs
 *
 * Moves test money only: it refuses to run against anything but testnet.
 */
import assert from 'node:assert/strict';
import { Keypair, api, ok, cfg, call, addr, i128, usdc, onboard, login, goOnline, paidAsk, step, sleep } from './lib.mjs';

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
