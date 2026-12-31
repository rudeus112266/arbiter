import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { MAX_DRAFT } from '../src/claims.js';

let server;
before(async () => { server = await spawnServer({ DEMO_ONLY: 'true', CLAIMS_RATE_LIMIT_MAX: '5', UK_RATE_LIMIT_MAX: '4', CASELAW_BASE_URL: 'http://127.0.0.1:9', UK_ARCHIVE_URL: 'http://127.0.0.1:9' }); });
after(() => server?.stop());

test('POST /claims/check: input is validated, an outage is not a verdict, and calls are limited', async () => {
  const send = (body) => postJson(`${server.base}/claims/check`, body);
  for (const text of [undefined, 7, '   ', 'x'.repeat(MAX_DRAFT + 1)]) assert.equal((await send({ text })).status, 400);
  const ok = await send({ text: 'Roe v. Wade, 410 U.S. 113 (1973)' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).claims[0].verdict, 'declined');
  assert.equal((await send({ text: 'x' })).status, 429);
});

test('POST /uk/check: same rules, its own limit, and too many quotes are refused with the reason', async () => {
  const send = (body) => postJson(`${server.base}/uk/check`, body);
  for (const text of [7, 'x'.repeat(MAX_DRAFT + 1)]) assert.equal((await send({ text })).status, 400);
  const many = await send({ text: `Smith v Jones [2016] UKSC 60 ${'“one two three four” '.repeat(31)}` });
  assert.equal(many.status, 400);
  assert.match((await many.json()).error, /30 quotes/);
  const ok = await send({ text: 'Smith v Jones [2016] UKSC 60' });
  assert.equal((await ok.json()).cases[0].status, 'unknown');
  assert.equal((await send({ text: 'x' })).status, 429);
});
