import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { exactMatchVote } from '../src/reconcile.js';

const agree = (a, b) => exactMatchVote([{ workerId: '1', answer: a }, { workerId: '2', answer: b }]).allAgree;

test('answers that mean different things are never counted as agreeing', () => {
  for (const [a, b] of [['1.5', '15'], ['-5', '5'], ['👍', '👎'], ['+', '-'], ['.5', '5'], ['$-3.20', '$320'], ['3/4', '34'], ['1,5', '15'], ['<5', '>5']]) assert.equal(agree(a, b), false, `${a} / ${b}`);
});

test('case, spacing and punctuation still do not matter', () => {
  for (const [a, b] of [['Yes.', 'yes'], ['1,000', '1000'], [' 1.5. ', '1.5'], ['Paris, France', 'paris france'], ['well-known', 'wellknown'], ['3 - 5', '3 5'], ['$5', '5']]) assert.equal(agree(a, b), true, `${a} / ${b}`);
});

test('a blank answer is refused', async () => {
  const server = await spawnServer();
  try {
    const res = await postJson(`${server.base}/app/answer`, { questionId: '1', workerId: 'x', answer: ' \n ' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /blank/);
  } finally {
    await server.stop();
  }
});
