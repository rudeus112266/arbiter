import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Keypair } from '@stellar/stellar-sdk';
import { forwardAsyncErrors, notFoundHandler, errorHandler } from '../src/httpSafety.js';
import { spawnServer, postJson } from './helpers/spawnServer.js';

const address = Keypair.random().publicKey();

describe('a store outage', () => {
  let server;
  before(async () => {
    server = await spawnServer({ ADMIN_TOKEN: 't' }, { preload: 'brokenStore.js' });
  });
  after(() => server.stop());

  test('answers every store-backed route with a generic 500 and never kills the process', async () => {
    const admin = { Authorization: 'Bearer t' };
    const calls = [
      ['/stats'],
      ['/leaderboard'],
      ['/oracle/123'],
      [`/workers/${address}/reputation`],
      ['/billing/account', { headers: { Authorization: 'Bearer ak_live_x' } }],
      ['/admin/transactions', { headers: admin }],
      ['/admin/workers', { headers: admin }],
      ['/admin/payers', { headers: admin }],
      ['/admin/fees', { headers: admin }],
      ['/admin/payouts', { headers: admin }],
      ['/admin/kyc', { headers: admin }],
      ['/oracle', { method: 'POST' }], // rateLimited() itself fails
      [`/workers/${address}/session/challenge`, { method: 'POST' }],
      [`/payers/${address}/session`, { method: 'POST' }],
      ['/sponsor/onboard/build', { method: 'POST' }],
    ];
    for (const [path, init] of calls) {
      const res = await fetch(server.base + path, init);
      const text = await res.text();
      assert.equal(res.status, 500, path);
      assert.equal(typeof JSON.parse(text).error, 'string', path);
      assert.doesNotMatch(text, /hunter2|store down|at .*\.js/, path);
    }
    assert.equal((await fetch(`${server.base}/health`)).status, 200);
    assert.equal(server.child.exitCode, null);
  });
});

describe('error responses', () => {
  let server;
  before(async () => {
    server = await spawnServer({ PUSH_RATE_LIMIT_MAX: '100' });
  });
  after(() => server.stop());

  test('malformed JSON is a 400 JSON error', async () => {
    const res = await fetch(`${server.base}/oracle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"question": ' });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body is not valid JSON' });
  });

  test('an oversized body is a 413 JSON error', async () => {
    const res = await postJson(`${server.base}/oracle`, { question: 'x'.repeat(200_000) });
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { error: 'request body is too large' });
  });

  test('an unknown path is a JSON 404, for any method', async () => {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await fetch(`${server.base}/no/such/route`, { method });
      assert.equal(res.status, 404, method);
      assert.deepEqual(await res.json(), { error: 'not found' });
    }
  });

  test('a malformed percent-encoding is a 400, not a 500', async () => {
    const res = await fetch(`${server.base}/oracle/%E0%A4%A`);
    assert.equal(res.status, 400);
    assert.equal(typeof (await res.json()).error, 'string');
  });

  test('routes that need a Stellar address refuse anything else with 400', async () => {
    const badChecksum = address.slice(0, -1) + (address.endsWith('A') ? 'B' : 'A');
    for (const bad of ['nope', badChecksum, 'S'.repeat(56)]) {
      for (const [path, method] of [
        [`/workers/${bad}/owed`, 'GET'],
        [`/workers/${bad}/stake`, 'GET'],
        [`/payers/${bad}/balance`, 'GET'],
        [`/payers/${bad}/questions`, 'GET'],
        [`/workers/${bad}/session/challenge`, 'POST'],
        [`/payers/${bad}/session/challenge`, 'POST'],
        [`/workers/${bad}/session`, 'POST'],
        [`/payers/${bad}/session`, 'POST'],
      ]) {
        const res = await fetch(server.base + path, { method });
        assert.equal(res.status, 400, path);
        assert.equal(typeof (await res.json()).error, 'string');
      }
    }
  });

  test('a chain failure on /owed and /stake does not leak the upstream message', async () => {
    for (const path of ['owed', 'stake']) {
      const res = await fetch(`${server.base}/workers/${address}/${path}`);
      assert.equal(res.status, 500);
      assert.match((await res.json()).error, /^failed to read/);
    }
  });
});

describe('forwardAsyncErrors + errorHandler in isolation', () => {
  let http;
  let base;
  before(async () => {
    const app = forwardAsyncErrors(express());
    app.set('x', 1);
    app.get('/setting', (req, res) => res.json({ x: app.get('x') }));
    app.get('/sync', () => { throw new Error('secret'); });
    app.get('/async', async () => { throw new Error('secret'); });
    app.get('/null', async () => { throw null; });
    app.get('/upstream', async () => { throw Object.assign(new Error('secret'), { status: 404 }); });
    app.get('/midstream', async (req, res) => { res.write('partial'); throw new Error('secret'); });
    app.get('/mw', [async () => { throw new Error('secret'); }], (req, res) => res.json({}));
    app.use(notFoundHandler);
    app.use(errorHandler);
    http = app.listen(0);
    base = `http://127.0.0.1:${http.address().port}`;
  });
  after(() => http.close());

  test('app.get(setting) still reads settings', async () => {
    assert.deepEqual(await (await fetch(`${base}/setting`)).json(), { x: 1 });
  });

  test('sync, async, array middleware and upstream-4xx errors are all a generic 500', async () => {
    for (const path of ['/sync', '/async', '/mw', '/upstream']) {
      const res = await fetch(base + path, { signal: AbortSignal.timeout(2000) });
      assert.equal(res.status, 500, path);
      assert.deepEqual(await res.json(), { error: 'internal server error' });
    }
  });

  test('an error after the response started drops the connection instead of hanging', async () => {
    await assert.rejects(async () => (await fetch(`${base}/midstream`, { signal: AbortSignal.timeout(2000) })).text(), (err) => err.name !== 'TimeoutError');
  });

  test('a rejection with no error object still gets a response', async () => {
    const res = await fetch(`${base}/null`, { signal: AbortSignal.timeout(2000) });
    assert.equal(res.status, 500);
  });
});
