import './helpers/chainEnv.js';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import './helpers/fakeChain.js';
import { getServer } from '../src/stellarClient.js';
import { recordOutcome } from '../src/dispatch.js';
import { getLeaderboard } from '../src/leaderboard.js';

test('the leaderboard reads stakes only for the rows it shows, and shares one result between visitors', async () => {
  let reads = 0;
  const rpc = getServer();
  const real = rpc.simulateTransaction;
  rpc.simulateTransaction = (tx) => { reads += 1; return real(tx); };

  const established = Keypair.random().publicKey();
  for (let i = 0; i < 5; i += 1) await recordOutcome(established, true);
  for (let i = 0; i < 10; i += 1) await recordOutcome(Keypair.random().publicKey(), true);

  const boards = await Promise.all(Array.from({ length: 5 }, () => getLeaderboard(50)));
  assert.deepEqual(boards[0].map((r) => r.workerId), [established]);
  await getLeaderboard(10);
  assert.equal(reads, 1);
});
