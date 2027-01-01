import './helpers/coverEnv.js';
import { chain, horizonError } from './helpers/fakeChain.js';
import { cover, terms } from './helpers/fakeCover.js';

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { signXdr } from './helpers/session.js';
import { config } from '../src/config.js';
import { store } from '../src/store.js';
import { coverConfigured, refusal } from '../src/coverChain.js';
import { makeOffer, startCover, payCover, readCover, startChallenge, payChallenge, listCovers, listMine, listChallenges, judge, sweepCovers } from '../src/covers.js';
import { checkDraft } from '../src/claims.js';
import { checkUkDraft } from '../src/ukCitations.js';

const FREE = 1_000n * 10_000_000n;
let n = 0;
const cite = (over) => ({ name: 'Brown v. Board of Education', year: '1954', separateOpinion: false, quotes: [`words ${n += 1}`], ...over });
const backed = { verdict: 'backed', citation: '347 U.S. 483' };
const offer = (over) => makeOffer(cite(over), backed).token;
const refuses = (status, re) => (err) => { assert.equal(err.status, status, err.stack); if (re) assert.match(err.message, re); return true; };
const evidence = { ground: 'not_in_opinion', explanation: 'I read all of 347 U.S. 483 and it is not there.' };
const paid = (who) => cover.balances.get(who.publicKey()) ?? 0n;

beforeEach(async () => {
  cover.reset(FREE);
  chain.reset();
  await store.delete('covers');
});

async function buy(buyer = Keypair.random(), token = offer()) {
  const { id, xdr } = await startCover(buyer.publicKey(), token);
  const result = await payCover(id, signXdr(xdr, buyer));
  return { id, buyer, result, xdr };
}
async function hunt(id, hunter = Keypair.random()) {
  const { evidence: hash, xdr } = await startChallenge(id, hunter.publicKey(), evidence);
  const result = await payChallenge(id, hash, signXdr(xdr, hunter));
  return { hunter, hash, xdr, result };
}
function booksBalance() {
  const { free, reserved, bonds } = cover.pool;
  const people = [...cover.balances.values()].reduce((a, b) => a + b, 0n);
  assert.equal(free + reserved + bonds + people, FREE);
}

test('buy, challenge, uphold: the buyer gets the cover, the hunter the reward', async () => {
  const { id, buyer, result } = await buy();
  assert.equal(result.status, 'active');
  assert.equal(cover.pool.reserved, terms.cover + terms.reward);
  const { hunter, hash, result: opened } = await hunt(id);
  assert.deepEqual(opened, { result: 'open' });
  const [seen] = await listChallenges();
  assert.equal(seen.evidence, hash);
  assert.equal(seen.explanation, evidence.explanation);
  assert.deepEqual(await judge(id, 'uphold', hash), { result: 'upheld' });
  assert.equal(paid(buyer), terms.cover - terms.fee);
  assert.equal(paid(hunter), terms.reward);
  booksBalance();
  assert.equal((await listMine(buyer.publicKey())).covers[0].status, 'upheld');
  assert.equal((await listMine(hunter.publicKey())).hunts[0].result, 'upheld');
  assert.deepEqual(await listCovers(), []);
  // The judge's click, again.
  assert.deepEqual(await judge(id, 'uphold', hash), { result: 'upheld' });
  assert.equal(chain.count('uphold'), 1);
});

test('only a citation our own check backed can be covered, word for word', async () => {
  assert.equal(makeOffer(cite(), { ...backed, verdict: 'declined' }), undefined);
  assert.equal(makeOffer(cite(), { ...backed, verdict: 'broken' }), undefined);
  assert.equal(makeOffer(cite({ year: null }), backed), undefined, 'no year to promise');
  assert.equal(makeOffer(cite({ separateOpinion: true }), backed), undefined, 'not the court speaking');

  const me = Keypair.random().publicKey();
  const real = offer();
  const [payload, mac] = real.split('.');
  const edited = JSON.parse(Buffer.from(payload, 'base64url'));
  edited.claim.quotes = ['something the court never said'];
  const forged = `${Buffer.from(JSON.stringify(edited)).toString('base64url')}.${mac}`;
  for (const bad of [forged, `${payload}.`, payload, `${real}.x`, '', null, undefined, {}, '.']) {
    await assert.rejects(startCover(me, bad), refuses(400));
  }
  const old = makeOffer(cite(), backed, Date.now() - 31 * 60_000).token;
  await assert.rejects(startCover(me, old), refuses(409, /expired/));
  assert.equal(chain.calls.length, 0);
});

test('the fingerprint on-chain is the hash of exactly what hunters are shown', async () => {
  const { id } = await buy();
  const [shown] = await listCovers();
  assert.equal(createHash('sha256').update(JSON.stringify(shown.claim)).digest('hex'), shown.fingerprint);
  assert.equal(cover.covers.get(BigInt(id)).claim.toString('hex'), shown.fingerprint);
});

test('what anyone can see: the claim and its end, not who bought it or what a hunter wrote', async () => {
  const { id, buyer } = await buy();
  const { hunter } = await hunt(id);
  const text = JSON.stringify([await listCovers(), await readCover(id)]);
  assert.deepEqual(Object.keys((await listCovers())[0]).sort(), ['claim', 'expiresAt', 'fingerprint', 'id', 'status']);
  for (const secret of [buyer.publicKey(), hunter.publicKey(), evidence.explanation]) assert.ok(!text.includes(secret));
});

test('a repeated or concurrent payment charges once', async () => {
  const buyer = Keypair.random();
  const { id, xdr } = await startCover(buyer.publicKey(), offer());
  const signed = signXdr(xdr, buyer);
  const results = await Promise.all([payCover(id, signed), payCover(id, signed), payCover(id, signed)]);
  assert.deepEqual(results.map((r) => r.status), ['active', 'active', 'active']);
  assert.equal((await payCover(id, signed)).status, 'active');
  assert.equal(chain.count('buy'), 1);
  assert.equal(paid(buyer), -terms.fee);
});

test('a lost reply after the money moved is found, not charged again', async () => {
  chain.behave = { buy: ['late'] };
  const { result, buyer } = await buy();
  assert.equal(result.status, 'active');
  assert.equal(paid(buyer), -terms.fee);
});

test('a reply lost and the network unreadable: says "pending", and the sweep finds it after a restart', async () => {
  const buyer = Keypair.random();
  const { id, xdr } = await startCover(buyer.publicKey(), offer());
  cover.viewsFail = Infinity;
  const result = await payCover(id, signXdr(xdr, buyer));
  assert.equal(result.pending, true);
  assert.deepEqual(await listCovers(), [], 'not shown before it is certain');
  cover.viewsFail = 0;
  await sweepCovers(); // all it has is the store and the chain
  assert.equal((await listCovers())[0].id, id);
});

test('a payment the network refuses takes nothing and can be tried again', async () => {
  const buyer = Keypair.random();
  const { id, xdr } = await startCover(buyer.publicKey(), offer());
  await assert.rejects(payCover(id, 'garbage'), refuses(400));
  const other = await startCover(buyer.publicKey(), offer());
  await assert.rejects(payCover(id, signXdr(other.xdr, buyer)), refuses(400), 'a different purchase');
  assert.equal(chain.count('buy'), 0);
  assert.equal((await payCover(id, signXdr(xdr, buyer))).status, 'active');
});

test('the contract\'s limits come back in plain words, before anything is signed', async () => {
  const buyer = Keypair.random();
  const token = offer();
  await buy(buyer, token);
  await assert.rejects(startCover(Keypair.random().publicKey(), token), refuses(409, /already covered/));
  await buy(buyer);
  await buy(buyer);
  await assert.rejects(startCover(buyer.publicKey(), offer()), refuses(409, /as many covers/));
  cover.pool.free = terms.cover + terms.reward - 1n;
  await assert.rejects(startCover(Keypair.random().publicKey(), offer()), refuses(409, /not set aside enough/));
});

test('challenges: bad evidence, own cover, a second hunter, and an ended cover are refused', async () => {
  const { id, buyer } = await buy();
  const h = Keypair.random().publicKey();
  for (const bad of [{ ground: 'overruled' }, { ground: 'toString' }, { explanation: 'wrong' }, { explanation: 'x'.repeat(1001) }, { explanation: 7 }, { link: 'javascript:alert(1)' }, { link: 'http://a.example' }]) {
    await assert.rejects(startChallenge(id, h, { ...evidence, ...bad }), refuses(400));
  }
  await assert.rejects(startChallenge('999', h, evidence), refuses(404));
  await assert.rejects(startChallenge('x', h, evidence), refuses(404));
  await assert.rejects(startChallenge(id, buyer.publicKey(), evidence), refuses(403, /your own/));
  const noQuotes = await buy(Keypair.random(), offer({ quotes: [], name: `Case ${n} v. State` }));
  await assert.rejects(startChallenge(noQuotes.id, h, evidence), refuses(400, /no quoted words/));

  // Two hunters prepare at once; only one gets in, the other pays nothing.
  const [a, b] = [Keypair.random(), Keypair.random()];
  const [ca, cb] = [await startChallenge(id, a.publicKey(), evidence), await startChallenge(id, b.publicKey(), evidence)];
  await payChallenge(id, ca.evidence, signXdr(ca.xdr, a));
  await assert.rejects(payChallenge(id, cb.evidence, signXdr(cb.xdr, b)), refuses(400));
  assert.equal(paid(b), 0n);
  assert.deepEqual((await listMine(b.publicKey())).hunts, []);

  cover.offset = 31 * 86_400;
  await assert.rejects(startChallenge(noQuotes.id, h, { ...evidence, ground: 'no_case' }), refuses(409, /ended/));
});

test('a rejected challenge costs the bond, the next hunter can still win, and an old decision cannot touch them', async () => {
  const { id } = await buy();
  const first = await hunt(id);
  assert.deepEqual(await judge(id, 'reject', first.hash), { result: 'rejected' });
  assert.equal(paid(first.hunter), -terms.bond);
  assert.equal((await listMine(first.hunter.publicKey())).hunts[0].result, 'rejected');
  const second = await hunt(id);
  await assert.rejects(judge(id, 'reject', first.hash), refuses(409, /no longer the open one/));
  await assert.rejects(judge(id, 'uphold', 'zz'), refuses(400));
  await assert.rejects(judge(id, 'pay me', second.hash), refuses(400));
  assert.deepEqual(await judge(id, 'uphold', second.hash), { result: 'upheld' });
  assert.equal(paid(second.hunter), terms.reward);
  booksBalance();
});

test('a decision whose reply is lost is reported as made, and is made once', async () => {
  for (const [decision, result] of [['uphold', 'upheld'], ['reject', 'rejected']]) {
    const { id } = await buy();
    const { hash } = await hunt(id);
    chain.behave = { [decision]: ['late'] };
    assert.deepEqual(await judge(id, decision, hash), { result });
    assert.equal(chain.applied.filter(([m, i]) => m === decision && i === BigInt(id)).length, 1);
  }
  booksBalance();
});

test('a decision that did not happen is not reported as made', async () => {
  const { id } = await buy();
  const { hash } = await hunt(id);
  chain.behave = { uphold: ['drop', 'drop', 'drop'] };
  await assert.rejects(judge(id, 'uphold', hash), refuses(502));
  assert.equal((await listChallenges()).length, 1);
});

test('the sweep ends covers that ran out and returns the bond when nobody judged', async () => {
  const quiet = await buy();
  const contested = await buy();
  const { hunter } = await hunt(contested.id);
  const later = async (days) => { cover.offset = days * 86_400; await sweepCovers(cover.now()); };
  await later(1);
  assert.equal(chain.count('expire') + chain.count('close_unjudged'), 0);
  await later(8);
  assert.equal(paid(hunter), 0n, 'bond back, no reward');
  assert.equal((await listMine(hunter.publicKey())).hunts[0].result, 'unjudged');
  await later(31);
  assert.equal((await listMine(quiet.buyer.publicKey())).covers[0].status, 'expired');
  assert.equal((await listCovers())[0].id, contested.id, 'got its paused days back');
  await later(60);
  assert.deepEqual(await listCovers(), []);
  assert.equal(cover.pool.reserved, 0n);
  booksBalance();
});

test('words of a cover never paid for are deleted', async () => {
  const buyer = Keypair.random();
  const { id } = await startCover(buyer.publicKey(), offer());
  await sweepCovers(cover.now() + 600);
  assert.ok(await store.get(`cover:${id}`), 'a payment could still land');
  await sweepCovers(cover.now() + 1_000);
  assert.equal(await store.get(`cover:${id}`), null);
  assert.deepEqual(await store.get('covers'), []);
});

test('a check offers cover with the contract\'s amounts, and stores nothing', async () => {
  const size = store.map.size;
  const entry = { name: 'Oliver BROWN v. BOARD OF EDUCATION', name_abbreviation: 'Brown v. Board of Education', decision_date: '1954-05-17', first_page: '483', last_page: '496', citations: [], court: {} };
  const archive = { volume: async () => [entry], opinion: async () => ({ casebody: { opinions: [{ type: 'majority', text: 'Separate educational facilities are inherently unequal.' }] } }), link: () => 'x' };
  const { cover: c, claims } = await checkDraft('Secret strategy. “Separate educational facilities are inherently unequal.” Brown v. Board of Education, 347 U.S. 483 (1954).', archive);
  assert.deepEqual([c.live, c.testMoney, c.amount, c.fee, c.reward, c.bond, c.days], [true, true, '50', '1', '10', '2', 30]);
  assert.deepEqual(claims[0].offer.claim, { citation: '347 U.S. 483', name: 'Brown v. Board of Education', year: '1954', quotes: ['Separate educational facilities are inherently unequal.'] });
  assert.equal(store.map.size, size);
});

const ukCase = (names, cite) => ({ find: async () => ({ names, cite, text: 'The appeal is allowed for these reasons.', paras: [], url: 'https://example.test/x' }) });
const ukOffer = async (draft, names) => (await checkUkDraft(draft, ukCase(names))).cases[0];

test('a genuine UK case cannot be turned into a payout: our name for it, no year, no guessed chamber', async () => {
  const { offer: sealed } = await ukOffer('“The appeal is allowed” Ali v SSHD [2016] UKUT 5 (IAC)', ['Ali v Secretary of State for the Home Department']);
  assert.deepEqual(sealed.claim, { citation: '[2016] UKUT 5 (IAC)', name: 'Ali v Secretary of State for the Home Department', quotes: ['The appeal is allowed'], source: 'https://example.test/x' });
  const { id } = await buy(Keypair.random(), sealed.token);
  await assert.rejects(startChallenge(id, Keypair.random().publicKey(), { ...evidence, ground: 'wrong_year' }), refuses(400, /did not promise a year/));
  const [shown] = await listCovers();
  assert.equal(createHash('sha256').update(JSON.stringify(shown.claim)).digest('hex'), shown.fingerprint);

  const invented = await ukOffer('Smith v Imaginary Holdings [2016] UKUT 5 (IAC)', ['Smith']);
  assert.deepEqual([invented.status, invented.offer], ['unknown', undefined]);
  assert.equal((await ukOffer('Smith v SSHD [2016] UKUT 5 (IAC)', ['Smith'])).offer.claim.name, 'Smith');
  const guessed = await ukOffer('Smith v SSHD [2016] UKUT 5', ['Smith']);
  assert.deepEqual([guessed.status, guessed.offer], ['match', undefined]);
});

test('a read from a node that is behind does not lose an open challenge', async () => {
  const { id } = await buy();
  const { hunter, hash } = await hunt(id);
  const now = cover.covers.get(BigInt(id));
  const { status, challenge } = now;
  Object.assign(now, { status: 'Active', challenge: null });
  await sweepCovers();
  Object.assign(now, { status, challenge });
  await sweepCovers();
  const result = async () => (await listMine(hunter.publicKey())).hunts[0].result;
  assert.equal(await result(), 'open');
  assert.equal((await listChallenges())[0].explanation, evidence.explanation);
  // Behind again just as the decision is made.
  Object.assign(now, { status: 'Active', challenge: null });
  await sweepCovers();
  Object.assign(now, { status, challenge });
  await judge(id, 'reject', hash);
  assert.equal(await result(), 'rejected');
});

test('one account cannot fill the list with purchases it never pays for', async () => {
  const buyer = Keypair.random();
  const token = offer();
  const tries = await Promise.allSettled(Array.from({ length: 9 }, () => startCover(buyer.publicKey(), token)));
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 5);
  assert.equal(tries.find((t) => t.status === 'rejected').reason.status, 429);
  assert.equal((await store.get('covers')).length, 5);
  assert.equal((await buy()).result.status, 'active', 'others are not affected');
});

test('after the judging time a hunter can win but not lose the bond', async () => {
  const { id } = await buy();
  const { hash } = await hunt(id);
  cover.offset = 7 * 86_400;
  await assert.rejects(judge(id, 'reject', hash), refuses(409, /run out/));
  assert.deepEqual(await judge(id, 'uphold', hash), { result: 'upheld' });
});

test('money an account could not receive is shown as waiting, and sent once it can be', async () => {
  const { id, buyer } = await buy();
  const { hash } = await hunt(id);
  cover.closed.add(buyer.publicKey());
  await judge(id, 'uphold', hash);
  assert.equal((await listMine(buyer.publicKey())).owed, '50');
  assert.equal(paid(buyer), -terms.fee);
  const other = await buy();
  const second = await hunt(other.id);
  cover.closed.add(other.buyer.publicKey());
  await judge(other.id, 'uphold', second.hash);
  cover.closed.clear();
  assert.equal((await listMine(other.buyer.publicKey())).owed, '50');
  for (let i = 0; i < 100 && cover.owed.has(other.buyer.publicKey()); i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await listMine(other.buyer.publicKey())).owed, undefined);
  assert.equal(paid(other.buyer), terms.cover - terms.fee);
});

test('cover is on only when asked for, on testnet, with a key and a contract', () => {
  assert.equal(coverConfigured(config), true);
  assert.equal(coverConfigured({ ...config, networkPassphrase: Networks.PUBLIC }), false);
  assert.equal(coverConfigured({ ...config, networkPassphrase: 'Test SDF Network ; september 2015' }), false);
  assert.equal(coverConfigured({ ...config, cover: { ...config.cover, enabled: false } }), false);
  assert.equal(coverConfigured({ ...config, cover: { ...config.cover, contractId: 'C' } }), false);
  assert.equal(coverConfigured({ ...config, demoOnly: true }), false);
  assert.equal(coverConfigured({ ...config, platformSecret: '' }), false);
});

test('an error from the money contract is not mistaken for one of ours', () => {
  assert.equal(refusal(new Error('HostError: Error(Contract, #7)\n...')).status, 409);
  const nested = refusal(new Error('HostError: Error(Context, InvalidAction)\n data:["balance is not sufficient to spend"] Error(Contract, #10)'));
  assert.equal(nested.status, 402);
  assert.equal(refusal(new Error('HostError: Error(Context, InvalidAction) Error(Contract, #10)')), null);
  assert.equal(refusal(horizonError(504)), null);
});
