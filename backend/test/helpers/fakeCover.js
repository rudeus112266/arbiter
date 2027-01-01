// The claim-cover contract on the in-memory chain: the same rules, error
// numbers and replies as contracts/claim-cover/src/lib.rs, whose own tests are
// the ones that prove the money rules.
import './coverEnv.js';
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { chain } from './fakeChain.js';
import { approvalMessage } from '../../src/coverApproval.js';

const U = 10_000_000n;
const platform = Keypair.fromSecret(process.env.PLATFORM_SECRET);
const contractId = process.env.COVER_CONTRACT_ID;
const DAY = 86_400;

export const terms = { fee: U, cover: 50n * U, reward: 10n * U, bond: 2n * U, cover_secs: 30 * DAY, judge_secs: 7 * DAY, max_live_per_buyer: 3 };
export const cover = {
  offset: 0, // seconds added to the clock
  pool: null,
  covers: null,
  claims: null,
  balances: null,
  owed: null,
  closed: null, // accounts that cannot receive
  viewsFail: 0,
  approver: platform.rawPublicKey(),
  now: () => Math.floor(Date.now() / 1000) + cover.offset,
  reset(free = 1_000n * U) {
    Object.assign(cover, { offset: 0, pool: { free, reserved: 0n, bonds: 0n }, covers: new Map(), claims: new Map(), balances: new Map(), owed: new Map(), closed: new Set(), viewsFail: 0 });
  },
};
cover.reset();

const fail = (n) => { throw new Error(`HostError: Error(Contract, #${n})\n\nEvent log (newest first): ...`); };
const live = (c) => ['Active', 'Challenged'].includes(c.status);
const pay = (who, amount) => {
  const book = amount > 0n && cover.closed.has(who) ? cover.owed : cover.balances;
  book.set(who, (book.get(who) ?? 0n) + amount);
};
const PROMISED = terms.cover + terms.reward;

const open = (id, evidence) => {
  const c = cover.covers.get(id) ?? fail(5);
  if (c.status !== 'Challenged') fail(11);
  if (evidence && !c.challenge.evidence.equals(evidence)) fail(15);
  return c;
};
const resume = (c) => Object.assign(c, { status: 'Active', expiresAt: c.expiresAt + cover.now() - c.challenge.openedAt, challenge: null });

/** Each rule checks first and returns what to do, so a dry run changes nothing. */
const rules = {
  buy([buyer, id, claim, validUntil, approval]) {
    const key = claim.toString('hex');
    if (cover.now() > Number(validUntil)) fail(9);
    if (cover.covers.has(id)) fail(6);
    if (cover.claims.has(key)) fail(7);
    if ([...cover.covers.values()].filter((c) => c.buyer === buyer && live(c)).length >= terms.max_live_per_buyer) fail(8);
    if (cover.pool.free < PROMISED) fail(4);
    const message = approvalMessage({ networkPassphrase: process.env.NETWORK_PASSPHRASE, contractId, buyer, coverId: id, claimHash: key, validUntil });
    if (!platform.verify(message, approval)) throw new Error('HostError: Error(Crypto, InvalidInput)');
    return () => {
      pay(buyer, -terms.fee);
      cover.pool.free += terms.fee - PROMISED;
      cover.pool.reserved += PROMISED;
      cover.claims.set(key, id);
      cover.covers.set(id, { buyer, claim, expiresAt: cover.now() + terms.cover_secs, status: 'Active', challenge: null });
    };
  },
  challenge([hunter, id, evidence]) {
    const c = cover.covers.get(id) ?? fail(5);
    if (c.status !== 'Active') fail(10);
    if (cover.now() >= c.expiresAt) fail(12);
    if (hunter === c.buyer) fail(14);
    return () => {
      pay(hunter, -terms.bond);
      cover.pool.bonds += terms.bond;
      Object.assign(c, { status: 'Challenged', challenge: { hunter, evidence, openedAt: cover.now() } });
    };
  },
  uphold([id, evidence]) {
    const c = open(id, evidence);
    return () => {
      c.status = 'Upheld';
      cover.pool.reserved -= PROMISED;
      cover.pool.bonds -= terms.bond;
      pay(c.buyer, terms.cover);
      pay(c.challenge.hunter, terms.reward + terms.bond);
    };
  },
  reject([id, evidence]) {
    const c = open(id, evidence);
    if (cover.now() >= c.challenge.openedAt + terms.judge_secs) fail(18);
    return () => {
      resume(c);
      cover.pool.bonds -= terms.bond;
      cover.pool.free += terms.bond;
    };
  },
  close_unjudged([id]) {
    const c = open(id);
    if (cover.now() < c.challenge.openedAt + terms.judge_secs) fail(16);
    return () => {
      const { hunter } = c.challenge;
      resume(c);
      cover.pool.bonds -= terms.bond;
      pay(hunter, terms.bond);
    };
  },
  collect([who]) {
    const amount = cover.owed.get(who) ?? fail(17);
    if (cover.closed.has(who)) throw new Error('HostError: Error(Contract, #13) trustline entry is missing');
    return () => { cover.owed.delete(who); pay(who, amount); };
  },
  expire([id]) {
    const c = cover.covers.get(id) ?? fail(5);
    if (c.status !== 'Active') fail(10);
    if (cover.now() < c.expiresAt) fail(13);
    return () => {
      c.status = 'Expired';
      cover.claims.delete(c.claim.toString('hex'));
      cover.pool.reserved -= PROMISED;
      cover.pool.free += PROMISED;
    };
  },
};

const map = (fields) => xdr.ScVal.scvMap(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val })));
const i128 = (v) => nativeToScVal(BigInt(v), { type: 'i128' });
const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
const address = (a) => new Address(a).toScVal();
const bytes = (b) => xdr.ScVal.scvBytes(b);

const views = {
  get_owed: ([who]) => i128(cover.owed.get(who) ?? 0n),
  get_terms: () => map({
    judge: address(platform.publicKey()), backer: address(platform.publicKey()), approver: bytes(cover.approver), token: address(contractId),
    fee: i128(terms.fee), cover: i128(terms.cover), reward: i128(terms.reward), bond: i128(terms.bond),
    cover_secs: u64(terms.cover_secs), judge_secs: u64(terms.judge_secs), max_live_per_buyer: nativeToScVal(terms.max_live_per_buyer, { type: 'u32' }),
  }),
  get_cover: ([id]) => {
    const c = cover.covers.get(id) ?? fail(5);
    return map({
      buyer: address(c.buyer), claim: bytes(c.claim), expires_at: u64(c.expiresAt), status: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(c.status)]),
      challenge: xdr.ScVal.scvVec(c.challenge ? [map({ hunter: address(c.challenge.hunter), evidence: bytes(c.challenge.evidence), opened_at: u64(c.challenge.openedAt) })] : []),
    });
  },
};

chain.others.set(contractId, {
  apply(method, args, dryRun) {
    const act = rules[method](args);
    if (!dryRun) act();
  },
  view(method, args) {
    if (cover.viewsFail > 0) {
      cover.viewsFail -= 1;
      throw Object.assign(new Error('rpc down'), { status: 400 });
    }
    try {
      return { result: { retval: views[method](args) } };
    } catch (err) {
      return { error: err.message };
    }
  },
});
