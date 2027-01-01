import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { spawnServer, postJson } from './helpers/spawnServer.js';
import { login, signXdr } from './helpers/session.js';
import { startArchive } from './helpers/fakeArchive.js';

const DRAFT = '“Separate educational facilities are inherently unequal.” Brown v. Board of Education, 347 U.S. 483 (1954).';
const admin = { Authorization: 'Bearer judge-token' };
let server;
let archive;
before(async () => {
  archive = await startArchive();
  server = await spawnServer({ CASELAW_BASE_URL: archive.url, ADMIN_TOKEN: 'judge-token', SPONSOR_RATE_LIMIT_MAX: '100' }, { preload: 'coverServer.js' });
});
after(() => { archive?.stop(); return server?.stop(); });

const read = async (res) => ({ status: res.status, body: await res.json() });
const post = async (path, body, headers) => read(await postJson(`${server.base}${path}`, body, headers));
const get = async (path, headers) => read(await fetch(`${server.base}${path}`, { headers }));

test('over HTTP, from pasted draft to payout', async () => {
  const [buyer, hunter] = [Keypair.random(), Keypair.random()];
  const [bt, ht] = [await login(server.base, buyer), await login(server.base, hunter)];
  const as = (kp, token, extra) => ({ address: kp.publicKey(), token, ...extra });

  const check = await post('/claims/check', { text: DRAFT });
  assert.equal(check.body.cover.live, true);
  assert.equal(check.body.cover.testMoney, true);
  assert.match(check.body.claims[0].actual.url, /^http:\/\/127\.0\.0\.1/, 'not the real archive');
  const offer = check.body.claims[0].offer.token;

  assert.equal((await post('/covers', { address: buyer.publicKey(), offer, agreed: true })).status, 401, 'not signed in');
  assert.equal((await post('/covers', as(buyer, ht, { offer, agreed: true }))).status, 401, 'someone else\'s sign-in');
  assert.equal((await post('/covers', as(buyer, bt, { offer }))).status, 400, 'did not agree');
  assert.equal((await post('/covers', as(buyer, offer, { offer, agreed: true }))).status, 401, 'an offer is not a sign-in');
  const { body: bought } = await post('/covers', as(buyer, bt, { offer, agreed: true }));
  assert.deepEqual((await get('/covers')).body.covers, [], 'nothing public before it is paid');
  assert.equal((await post(`/covers/${bought.id}/pay`, {})).status, 400);
  assert.equal((await post(`/covers/${bought.id}/pay`, { xdr: signXdr(bought.xdr, buyer) })).body.status, 'active');
  assert.equal((await get('/covers')).body.covers[0].claim.citation, '347 U.S. 483');

  const why = { ground: 'not_in_opinion', explanation: 'Page 495 says something else entirely.', link: 'https://example.com/op' };
  assert.equal((await post(`/covers/${bought.id}/challenge`, { address: hunter.publicKey(), ...why })).status, 401);
  const { body: c } = await post(`/covers/${bought.id}/challenge`, as(hunter, ht, why));
  assert.deepEqual((await post(`/covers/${bought.id}/challenge/${c.evidence}/pay`, { xdr: signXdr(c.xdr, hunter) })).body, { result: 'open' });

  const decide = (headers, body = { decision: 'uphold', evidence: c.evidence }) => post(`/admin/covers/${bought.id}/decision`, body, headers);
  assert.equal((await decide({})).status, 401);
  assert.equal((await decide({ Authorization: `Bearer ${ht}` })).status, 401);
  assert.equal((await get('/admin/covers')).status, 401);
  assert.equal((await get('/admin/covers', admin)).body.challenges[0].link, why.link);
  assert.equal((await decide(admin, {})).status, 400);
  assert.deepEqual((await decide(admin)).body, { result: 'upheld' });

  assert.equal((await post('/covers/mine', { address: buyer.publicKey() })).status, 401);
  assert.equal((await post('/covers/mine', as(buyer, bt))).body.covers[0].status, 'upheld');
  assert.equal((await post('/covers/mine', as(hunter, ht))).body.hunts[0].result, 'upheld');
  assert.equal((await get('/covers/123')).status, 404);
  assert.ok(!server.output.includes('inherently unequal'), 'the draft and quote never reach the log');
});

test('switched off, nothing is offered or sold and the $50 stays a label', async () => {
  const off = await spawnServer({ COVER_ENABLED: 'false', CASELAW_BASE_URL: archive.url }, { preload: 'coverServer.js' });
  try {
    const kp = Keypair.random();
    const token = await login(off.base, kp);
    const check = await (await postJson(`${off.base}/claims/check`, { text: DRAFT })).json();
    assert.equal(check.claims[0].verdict, 'backed');
    assert.equal(check.cover.live, false);
    assert.equal(check.claims[0].offer, undefined);
    assert.equal((await postJson(`${off.base}/covers`, { address: kp.publicKey(), token, agreed: true, offer: 'x.y' })).status, 503);
  } finally {
    await off.stop();
  }
});

test('the server refuses to start with cover on for any other network', async () => {
  await assert.rejects(
    spawnServer({ COVER_ENABLED: 'true', NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' }),
    (err) => { assert.equal(err.code, 1); assert.match(err.output, /testnet only/); return true; },
  );
});
