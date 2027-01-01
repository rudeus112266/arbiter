// Drives one paid question through the real fulfilment code on fakeChain.
import { Keypair } from '@stellar/stellar-sdk';
import { chain } from './fakeChain.js';
import { startFulfillment, getJobStatus } from '../../src/oracle.js';
import { registerWorker, unregisterWorker, submitAnswer } from '../../src/dispatch.js';

export const payer = Keypair.random().publicKey();
let nextId = 1;
let online = [];

/** Workers who answer the moment they are asked; null = stays silent. */
export function workersAnswering(answers) {
  return answers.map((answer) => {
    const id = Keypair.random().publicKey();
    const res = {
      write(chunk) {
        const match = /^event: question\ndata: (.*)\n/.exec(chunk);
        if (match && answer !== null) queueMicrotask(() => submitAnswer(JSON.parse(match[1]).questionId, id, answer));
        return true;
      },
    };
    registerWorker(id, res, []);
    online.push([id, res]);
    return id;
  });
}

export function allOffline() {
  for (const [id, res] of online) unregisterWorker(id, res);
  online = [];
}

export async function ask({ quorumSize = 3, timeoutMs = 40, instant = false } = {}) {
  const id = String(nextId++);
  chain.questions.set(id, { payer, amount: 2_500_000n, status: 'Pending' });
  const tier = instant ? { key: 'instant', instant, quorumSize: 0, timeoutMs: 0 } : { key: 'standard', quorumSize, timeoutMs };
  await startFulfillment(id, { question: 'What is 2+2?', category: null }, { ...tier, priceStroops: 2_500_000n }, payer);
  return id;
}

export async function settled(id) {
  for (let i = 0; i < 1500; i += 1) {
    const job = await getJobStatus(id);
    if (job?.status === 'settled') return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`question ${id} never settled`);
}
