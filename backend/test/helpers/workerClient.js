import { Keypair, Account, Address, Contract, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { postJson } from './spawnServer.js';
import { login, PASSPHRASE } from './session.js';

/** Connects a worker; collects question events and optionally answers them. */
export async function online(server, answer) {
  const kp = Keypair.random();
  const token = await login(server.base, kp, 'workers');
  const ctl = new AbortController();
  const res = await fetch(`${server.base}/app/events?${new URLSearchParams({ worker: kp.publicKey(), token })}`, { signal: ctl.signal });
  const seen = [];
  const ended = (async () => {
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
    return 'ended';
  })().catch(() => 'broken');
  return { seen, ended, stop: () => ctl.abort() };
}

/** Quotes a standard question and pays for it through /sponsor/pay. */
export async function quoteAndPay(server) {
  const payer = Keypair.random();
  const quote = await (await postJson(`${server.base}/oracle`, { question: 'What is 2+2?' })).json();
  const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(quote.contractId).call('submit', new Address(payer.publicKey()).toScVal(),
      nativeToScVal(BigInt(quote.questionId), { type: 'u64' }), nativeToScVal(BigInt(quote.amountStroops), { type: 'i128' })))
    .setTimeout(60).build();
  tx.sign(payer);
  const pay = await postJson(`${server.base}/sponsor/pay`, { xdr: tx.toXDR(), payerAddress: payer.publicKey(), questionId: quote.questionId });
  if (pay.status !== 200) throw new Error(`pay failed: ${pay.status} ${await pay.text()}`);
  return { ...quote, headers: { 'X-Question-Id': quote.questionId, 'X-Payment-Tx': (await pay.json()).hash } };
}

export async function until(check) {
  for (let i = 0; i < 300; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('condition never became true');
}

/** How many times the fake network applied this call (see chainServer.js). */
export const chainCount = (server, method) => server.output.split('\n').filter((l) => l === `CHAIN ${method}`).length;
