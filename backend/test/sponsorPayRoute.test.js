import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Account, Address, Contract, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { login, PASSPHRASE } from './helpers/session.js';

let server;
before(async () => {
  server = await spawnServer({ PUSH_RATE_LIMIT_MAX: '100', WORKER_RATE_LIMIT_MAX_CONNECTIONS: '20' }, { preload: 'chainServer.js' });
});
after(() => server.stop());

const chainCount = (method) => server.output.split('\n').filter((l) => l === `CHAIN ${method}`).length;

/** Connects a worker; collects question events and optionally answers them. */
async function online(answer) {
  const kp = Keypair.random();
  const token = await login(server.base, kp, 'workers');
  const ctl = new AbortController();
  const res = await fetch(`${server.base}/app/events?${new URLSearchParams({ worker: kp.publicKey(), token })}`, { signal: ctl.signal });
  const seen = [];
  (async () => {
    let buf = '';
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString();
      const events = buf.split('\n\n');
      buf = events.pop();
      for (const e of events.filter((x) => x.startsWith('event: question'))) {
        const { questionId } = JSON.parse(e.split('data: ')[1]);
        seen.push(questionId);
        if (answer) await postJson(`${server.base}/app/answer`, { questionId, workerId: kp.publicKey(), answer, token });
      }
    }
  })().catch(() => {});
  return { seen, stop: () => ctl.abort() };
}

async function quoteAndPay() {
  const payer = Keypair.random();
  const quote = await (await postJson(`${server.base}/oracle`, { question: 'What is 2+2?' })).json();
  const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(quote.contractId).call('submit', new Address(payer.publicKey()).toScVal(),
      nativeToScVal(BigInt(quote.questionId), { type: 'u64' }), nativeToScVal(BigInt(quote.amountStroops), { type: 'i128' })))
    .setTimeout(60).build();
  tx.sign(payer);
  const pay = await postJson(`${server.base}/sponsor/pay`, { xdr: tx.toXDR(), payerAddress: payer.publicKey(), questionId: quote.questionId });
  assert.equal(pay.status, 200);
  return { ...quote, headers: { 'X-Question-Id': quote.questionId, 'X-Payment-Tx': (await pay.json()).hash } };
}

async function until(check) {
  for (let i = 0; i < 300; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('condition never became true');
}
const settled = (id) => until(async () => {
  const job = await (await fetch(`${server.base}/oracle/${id}`)).json();
  return job.status === 'settled' && job;
});

test('paying starts the work once, whether or not the browser also reports it', async () => {
  const workers = await Promise.all([online(), online(), online()]);
  const q = await quoteAndPay();
  // The browser's own report, twice, racing the server's.
  const replies = await Promise.all([1, 2].map(() => postJson(`${server.base}/oracle`, { question: 'x' }, q.headers)));
  assert.deepEqual(replies.map((r) => r.status), [202, 202]);
  await until(() => workers.every((w) => w.seen.length > 0));
  await new Promise((r) => setTimeout(r, 200));
  for (const w of workers) assert.deepEqual(w.seen, [q.questionId]);
  for (const w of workers) w.stop();
});

test('a browser that vanishes after paying still gets its question answered and settled once', async () => {
  const workers = await Promise.all([online('four'), online('four'), online('four')]);
  const q = await quoteAndPay();
  const job = await settled(q.questionId);
  assert.equal(job.outcome, 'resolved');
  assert.equal(job.answer, 'four');
  assert.equal(chainCount('resolve'), 1);

  // ...and coming back after it is all over is a 202, not "payment not found".
  const late = await postJson(`${server.base}/oracle`, { question: 'x' }, q.headers);
  assert.equal(late.status, 202);
  assert.equal((await late.json()).jobId, q.questionId);
  assert.equal(chainCount('resolve'), 1);
  for (const w of workers) w.stop();
});

test('a payment that is refused starts nothing', async () => {
  const res = await postJson(`${server.base}/sponsor/pay`, { xdr: 'garbage', payerAddress: Keypair.random().publicKey(), questionId: '1' });
  assert.equal(res.status, 400);
});
