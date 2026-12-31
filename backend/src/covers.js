import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { store } from './store.js';
import { logger } from './logger.js';
import { nextQuestionId } from './pendingQuestions.js';
import { stroopsToUsdc } from './pricing.js';
import {
  CoverError, coverTerms, getCoverOnChain, buyForSigning, challengeForSigning, relayBuy, relayChallenge,
  judgeOnChain, expireOnChain, getOwedOnChain, collectOnChain, closeUnjudgedOnChain, coverConfigured, refusal,
} from './coverChain.js';

/**
 * Cover on a citation we backed, and the hunters who try to prove it wrong.
 * What is promised and who decides: docs/backed-claims.md.
 *
 * The contract is the only authority on money and status. What is kept here is
 * what the contract cannot hold: the words of the claim and of the challenge.
 * Every status below is a copy, corrected by sync().
 */
const OFFER_TTL_MS = 30 * 60_000;
const APPROVAL_SECS = 600;
const MAX_OPEN = 2_000;
const MAX_UNPAID = 5; // purchases one account may leave waiting
const EVIDENCE_TTL_MS = 24 * 60 * 60_000; // until the challenge is seen on-chain
const KEEP_ENDED_MS = 90 * 24 * 60 * 60_000; // for people's own history
const nowSecs = () => Math.floor(Date.now() / 1000);

const coverKey = (id) => `cover:${id}`;
const evidenceKey = (hash) => `cover-evidence:${hash}`;
const mineKey = (address) => `cover-mine:${address}`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// ---- offers: "our check backed exactly this" -----------------------------

const tidy = (s) => String(s).replace(/\s+/g, ' ').trim();
/** One spelling per claim, so its fingerprint can be recomputed by anyone. */
const claimText = (c) => JSON.stringify({ citation: c.citation, name: c.name, year: c.year, quotes: c.quotes, source: c.source });
const seal = (payload) => createHmac('sha256', config.session.secret).update(`cover-offer:${payload}`).digest();

/**
 * For a claim the check just backed, a sealed note the browser can bring back
 * to take cover. Nothing is stored for it. Returns undefined when the promise
 * (docs/backed-claims.md) would not fit: no year, or a dissent's words.
 * `withoutYear`: the claim says nothing about the year, so nobody can win on it.
 */
export function makeOffer(cite, result, now = Date.now()) {
  if (result.verdict !== 'backed' || !cite.name || !(cite.year || result.withoutYear) || cite.separateOpinion) return undefined;
  const claim = { citation: tidy(result.citation), name: tidy(cite.name), ...(!result.withoutYear && { year: cite.year }), quotes: cite.quotes.map(tidy), ...(result.source?.url && { source: result.source.url }) };
  const payload = Buffer.from(JSON.stringify({ claim, exp: now + OFFER_TTL_MS })).toString('base64url');
  return { claim, token: `${payload}.${seal(payload).toString('base64url')}` };
}

function openOffer(token) {
  const [payload, mac, extra] = typeof token === 'string' ? token.split('.') : [];
  const given = Buffer.from(mac || '', 'base64url');
  const real = seal(payload || '');
  if (extra !== undefined || given.length !== real.length || !timingSafeEqual(given, real)) {
    throw new CoverError(400, 'we did not make this offer. Check your draft again');
  }
  const { claim, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (Date.now() > exp) throw new CoverError(409, 'this offer has expired. Check your draft again');
  return claim;
}

// ---- records ---------------------------------------------------------------

// One writer at a time: overlapping read-then-write updates would lose an id.
let indexing = Promise.resolve();
function changeIndex(change) {
  const done = indexing.then(async () => store.set('covers', change((await store.get('covers')) || [])));
  indexing = done.catch(() => {});
  return done;
}

const publicView = ({ id, claim, claimHash, status, expiresAt }) => ({ id, claim, fingerprint: claimHash, status, expiresAt });

async function requireTerms() {
  const terms = await coverTerms();
  if (!terms) throw new CoverError(503, 'no money stands behind citations on this server right now');
  return terms;
}

async function getCover(id) {
  const cover = /^\d{1,20}$/.test(id) ? await store.get(coverKey(id)) : null;
  if (!cover) throw new CoverError(404, 'we have no such cover');
  return cover;
}

/** Copies what the contract says into our record and returns it. `outcome`
 * says how a challenge ended when we are the ones who ended it. */
export async function sync(id, outcome) {
  const cover = await store.get(coverKey(id));
  const chain = await getCoverOnChain(id);
  if (!cover || !chain) return cover;
  // Same number, different cover: only possible if this server's records and
  // the contract got out of step. Never show one claim's words for another.
  if (chain.claimHash !== cover.claimHash || chain.buyer !== cover.buyer) {
    logger.error({ coverId: id }, 'a cover on-chain does not match our record of it');
    return cover;
  }
  const before = cover.challenge?.evidence;
  const next = { ...cover, status: chain.status, expiresAt: chain.expiresAt, challenge: chain.challenge };
  if (before && before !== chain.challenge?.evidence) await closeEvidence(before, outcome ?? 'closed');
  if (chain.challenge) {
    const evidence = await store.get(evidenceKey(chain.challenge.evidence));
    if (chain.status === 'upheld') await closeEvidence(chain.challenge.evidence, 'upheld');
    // Also drops the expiry: from here on a judge needs these words. 'closed'
    // here means an earlier read came from a node that was behind.
    else if (['unpaid', 'closed'].includes(evidence?.result)) await store.set(evidenceKey(evidence.hash), { ...evidence, result: 'open' });
  }
  await store.set(coverKey(id), next);
  return next;
}

async function closeEvidence(hash, result) {
  const evidence = await store.get(evidenceKey(hash));
  // 'closed' only means "it is gone and we don't know how": a real outcome replaces it.
  if (evidence && evidence.result !== result && ['unpaid', 'open', 'closed'].includes(evidence.result)) await store.set(evidenceKey(hash), { ...evidence, result }, KEEP_ENDED_MS);
}

/** After a transaction: our node may be a ledger behind the one that took it. */
async function syncUntil(id, happened) {
  let cover = null;
  for (let look = 0; look < 4; look += 1) {
    if (look > 0) await new Promise((r) => setTimeout(r, config.settlementRecheckMs));
    try {
      cover = await sync(id);
      if (cover && happened(cover)) return cover;
    } catch (err) {
      logger.warn({ err, coverId: id }, 'could not read a cover back yet');
    }
  }
  return null;
}

const unpaidKey = (buyer) => `cover-unpaid:${buyer}`;
/** Room for one more purchase that is not paid yet. Without a limit, one
 * account could fill the list for everybody without spending anything. */
function reserveUnpaid(buyer, id, until) {
  const done = indexing.then(async () => {
    const waiting = ((await store.get(unpaidKey(buyer))) || []).filter((w) => w.until > nowSecs());
    if (waiting.length >= MAX_UNPAID) throw new CoverError(429, 'you have started this too many times. Please try again in 15 minutes');
    await store.set(unpaidKey(buyer), [...waiting, { id, until }], (until - nowSecs()) * 1000);
  });
  indexing = done.catch(() => {});
  return done;
}

// ---- buyers ------------------------------------------------------------------

/** Step 1: checks the offer and returns a payment for the buyer to sign. */
export async function startCover(buyer, offerToken) {
  await requireTerms();
  const claim = openOffer(offerToken);
  if (((await store.get('covers')) || []).length >= MAX_OPEN) throw new CoverError(503, 'we cannot take more covers right now');
  const id = (await nextQuestionId()).toString();
  const cover = { id, buyer, claim, claimHash: sha256(claimText(claim)), status: 'unpaid', validUntil: nowSecs() + APPROVAL_SECS, createdAt: Date.now() };
  const xdr = await buyForSigning(cover);
  await reserveUnpaid(buyer, id, cover.validUntil + DROP_UNPAID_SECS);
  // Kept from here on, before any money can move, so a payment always finds
  // its words. Dropped by the sweep if it is never paid.
  await store.set(coverKey(id), cover);
  await changeIndex((ids) => [id, ...ids]);
  await store.hsetnx(mineKey(buyer), `cover:${id}`, id);
  return { ...publicView(cover), xdr };
}

/** Step 2: sends the signed payment. Safe to repeat: the contract takes each
 * cover once. `pending` means it was sent and we could not see the result. */
export async function payCover(id, signedXdr) {
  await requireTerms();
  const cover = await getCover(id);
  if (cover.status !== 'unpaid') return publicView(cover);
  if (nowSecs() > cover.validUntil) throw new CoverError(409, 'this offer has expired. Check your draft again');
  const paid = await relay(id, () => relayBuy(signedXdr, cover), (c) => c.status !== 'unpaid');
  return paid ? publicView(paid) : { ...publicView(cover), pending: true };
}

/** Sends, then believes only the contract. Resolves the cover once `happened`,
 * or null if it was sent and we can't tell. */
async function relay(id, send, happened) {
  try {
    await send();
  } catch (err) {
    if (!err.unconfirmed) {
      logger.warn({ err: err.message, coverId: id }, 'a cover transaction was not accepted');
      // "Refused" can also mean "already done" when the first reply was lost.
      const cover = await sync(id).catch(() => null);
      if (cover && happened(cover)) return cover;
      throw new CoverError(400, 'the payment did not go through. Please try again');
    }
  }
  return syncUntil(id, happened);
}

export async function readCover(id) {
  const cover = await getCover(id);
  if (cover.status !== 'unpaid') return publicView(cover);
  return publicView((await sync(id).catch(() => null)) ?? cover);
}

// ---- hunters -------------------------------------------------------------------

export async function listCovers() {
  const covers = await Promise.all(((await store.get('covers')) || []).map((id) => store.get(coverKey(id))));
  return covers.filter((c) => c && ['active', 'challenged'].includes(c.status)).map(publicView);
}

export const GROUNDS = Object.freeze({
  no_case: 'There is no case at that citation',
  wrong_name: 'The case there has a different name',
  wrong_year: 'It was decided in a different year',
  not_in_opinion: 'The quoted words are not in the judgment',
});

function readEvidence({ ground, explanation, link }, cover) {
  if (!Object.hasOwn(GROUNDS, ground)) throw new CoverError(400, 'choose what is wrong');
  if (ground === 'wrong_year' && !cover.claim.year) throw new CoverError(400, 'we did not promise a year for this case');
  if (ground === 'not_in_opinion' && cover.claim.quotes.length === 0) throw new CoverError(400, 'this citation has no quoted words');
  const text = typeof explanation === 'string' ? explanation.trim() : '';
  if (text.length < 20 || text.length > 1000) throw new CoverError(400, 'say where to look, in 20 to 1000 characters');
  let url = null;
  if (link) {
    url = typeof link === 'string' && link.length <= 500 && URL.canParse(link) ? new URL(link) : null;
    if (url?.protocol !== 'https:') throw new CoverError(400, 'the link must start with https://');
  }
  return { ground, explanation: text, link: url?.href ?? null };
}

export async function startChallenge(id, hunter, input) {
  await requireTerms();
  const cover = await getCover(id);
  if (cover.status === 'unpaid') throw new CoverError(404, 'we have no such cover');
  // The random part makes every challenge distinct, so that a decision on one
  // can never fit a later one, and keeps the public fingerprint unguessable.
  const evidence = { coverId: id, hunter, ...readEvidence(input, cover), nonce: randomBytes(16).toString('hex') };
  const hash = sha256(JSON.stringify(evidence));
  const xdr = await challengeForSigning({ ...evidence, hash });
  await store.set(evidenceKey(hash), { ...evidence, hash, result: 'unpaid' }, EVIDENCE_TTL_MS);
  await store.hsetnx(mineKey(hunter), `hunt:${hash}`, id);
  return { evidence: hash, xdr };
}

export async function payChallenge(id, hash, signedXdr) {
  await requireTerms();
  const evidence = /^[0-9a-f]{64}$/.test(hash) ? await store.get(evidenceKey(hash)) : null;
  if (!evidence || evidence.coverId !== id) throw new CoverError(404, 'we have no such challenge. Please start again');
  if (evidence.result !== 'unpaid') return { result: evidence.result };
  const seen = await relay(id, () => relayChallenge(signedXdr, evidence), (c) => c.challenge?.evidence === hash);
  return seen ? { result: 'open' } : { result: 'unpaid', pending: true };
}

// ---- both ----------------------------------------------------------------------

export async function listMine(address) {
  const entries = Object.entries(await store.hgetall(mineKey(address)));
  const covers = [];
  const hunts = [];
  for (const [field, id] of entries) {
    const cover = await store.get(coverKey(id));
    if (!cover || cover.status === 'unpaid') continue;
    if (field.startsWith('cover:')) covers.push(publicView(cover));
    else {
      const evidence = await store.get(evidenceKey(field.slice('hunt:'.length)));
      if (evidence && evidence.result !== 'unpaid') hunts.push({ ...publicView(cover), ground: GROUNDS[evidence.ground], result: evidence.result });
    }
  }
  const decided = [...covers.map((c) => c.status), ...hunts.map((h) => h.result)].some((s) => ['upheld', 'unjudged'].includes(s));
  const owed = decided ? await readOwed(address) : 0n;
  return { covers, hunts, ...(owed > 0n && { owed: stroopsToUsdc(owed).replace(/\.?0+$/, '') }) };
}

const collecting = new Map();
/** Money the contract could not deliver, in its smallest unit. Looking also
 * sets off another try, at most once a minute per account. */
async function readOwed(address) {
  try {
    const owed = BigInt((await getOwedOnChain(address)) ?? 0);
    if (owed > 0n && !(collecting.get(address) > Date.now())) {
      collecting.set(address, Date.now() + 60_000);
      setTimeout(() => collecting.delete(address), 60_000).unref();
      collectOnChain(address).catch((err) => logger.warn({ err: err.message }, 'a payment still cannot be delivered'));
    }
    return owed;
  } catch (err) {
    logger.warn({ err }, 'could not read what an account is owed');
    return 0n;
  }
}

// ---- the judge -------------------------------------------------------------------

export async function listChallenges() {
  const covers = await Promise.all(((await store.get('covers')) || []).map((id) => store.get(coverKey(id))));
  return Promise.all(covers.filter((c) => c?.status === 'challenged').map(async (c) => {
    const e = await store.get(evidenceKey(c.challenge.evidence));
    return {
      ...publicView(c), evidence: c.challenge.evidence, openedAt: c.challenge.openedAt,
      ground: e ? GROUNDS[e.ground] : null, explanation: e?.explanation ?? null, link: e?.link ?? null,
    };
  }));
}

/** `evidence` is the challenge the judge read; the contract refuses if another
 * one is open by now. Nothing here can name a person or an amount. */
export async function judge(id, decision, evidence) {
  const { judgeSecs } = await requireTerms();
  if (!['uphold', 'reject'].includes(decision) || !/^[0-9a-f]{64}$/.test(evidence)) {
    throw new CoverError(400, 'decision must be uphold or reject, with the evidence id it is about');
  }
  const { challenge } = await getCover(id);
  let outcome = decision === 'uphold' ? 'upheld' : 'rejected';
  try {
    await judgeOnChain(id, decision, evidence);
  } catch (err) {
    // Maybe only the reply was lost, so ask the contract what happened.
    const chain = await getCoverOnChain(id).catch(() => null);
    const isOpen = chain?.status === 'challenged' && chain.challenge.evidence === evidence;
    const upheld = chain?.status === 'upheld' && chain.challenge.evidence === evidence;
    const wasThisOne = challenge?.evidence === evidence;
    const happened = chain && wasThisOne && !isOpen && upheld === (decision === 'uphold');
    if (!happened) {
      logger.error({ err, coverId: id, decision }, 'a decision was not confirmed');
      throw refusal(err) ?? new CoverError(502, 'the decision was not confirmed. Look at the challenge again before repeating it');
    }
    // Only a judge or the end of the judging time can close one.
    if (outcome === 'rejected' && nowSecs() >= challenge.openedAt + judgeSecs) outcome = 'closed';
  }
  logger.info({ coverId: id, outcome, evidence }, 'a challenge was judged');
  await closeEvidence(evidence, outcome);
  await sync(id).catch((err) => logger.warn({ err, coverId: id }, 'decided, but not read back yet'));
  return { result: outcome };
}

// ---- recovery --------------------------------------------------------------------

const SWEEP_MS = 60_000;
const DROP_UNPAID_SECS = 300; // past the approval's end, in case our node is behind

/**
 * One pass over every open cover, from nothing but the store and the chain, so
 * it also finishes whatever a crash or a lost reply interrupted: payments we
 * never saw land, covers that ran out, challenges nobody judged.
 */
export async function sweepCovers(now = nowSecs()) {
  const terms = await coverTerms();
  if (!terms) return;
  const done = new Set();
  for (const id of (await store.get('covers')) || []) {
    try {
      let cover = await sync(id);
      if (cover?.status === 'unpaid' && now > cover.validUntil + DROP_UNPAID_SECS && !(await getCoverOnChain(id))) {
        await store.delete(coverKey(id)); // never paid, so we don't keep its words
        cover = null;
      }
      if (cover?.status === 'active' && now >= cover.expiresAt) {
        await expireOnChain(id);
        cover = await sync(id);
      }
      if (cover?.status === 'challenged' && now >= cover.challenge.openedAt + terms.judgeSecs) {
        await closeUnjudgedOnChain(id);
        cover = await sync(id, 'unjudged');
      }
      const ended = ['upheld', 'expired'].includes(cover?.status);
      if (ended) await store.set(coverKey(id), cover, KEEP_ENDED_MS);
      if (!cover || ended) done.add(id);
    } catch (err) {
      logger.error({ err, coverId: id }, 'could not bring a cover up to date, will retry');
    }
  }
  if (done.size) await changeIndex((ids) => ids.filter((id) => !done.has(id)));
}

/** Returns stop(), which resolves once a pass already under way is done. */
export function startCoverSweep() {
  if (!coverConfigured()) return async () => {};
  let running = null;
  const pass = () => {
    running ??= sweepCovers().catch((err) => logger.error({ err }, 'cover sweep failed')).finally(() => { running = null; });
  };
  const handle = setInterval(pass, SWEEP_MS);
  handle.unref?.();
  pass();
  return async () => {
    clearInterval(handle);
    await running;
  };
}
