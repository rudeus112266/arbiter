import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer } from './helpers/spawnServer.js';

let server;
before(async () => {
  server = await spawnServer({ READ_RATE_LIMIT_MAX: '3' }, { preload: 'chainServer.js' });
});
after(() => server.stop());

test('routes that read the chain for anyone share a per-visitor limit', async () => {
  const g = Keypair.random().publicKey();
  const paths = [`/workers/${g}/owed`, `/workers/${g}/stake`, '/leaderboard', `/workers/${g}/owed`];
  const statuses = [];
  for (const p of paths) statuses.push((await fetch(server.base + p)).status);
  assert.deepEqual(statuses, [200, 200, 200, 429]);
  assert.equal((await fetch(`${server.base}/health`)).status, 200);
});
