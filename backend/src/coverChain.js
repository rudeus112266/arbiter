import { Contract, Networks, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { addressArg, decodeStatus, getAdminKeypair, getServer, invokeAsAdmin, RPC_READ_RETRY, simulateReadOnly, u64Arg } from './stellarClient.js';
import { relayFeeBump } from './sponsor.js';
import { interfaceMismatches } from './contractCheck.js';
import { signApproval } from './coverApproval.js';
import { withRetry } from './retry.js';
import { logger } from './logger.js';

/** Everything the server says to, or asks of, the claim-cover contract. */

export const COVER_INTERFACE = Object.freeze({
  buy: 'Address, U64, BytesN, U64, BytesN',
  challenge: 'Address, U64, BytesN',
  uphold: 'U64, BytesN',
  reject: 'U64, BytesN',
  close_unjudged: 'U64',
  expire: 'U64',
  get_cover: 'U64',
  get_terms: '',
  get_pool: '',
  get_owed: 'Address',
  collect: 'Address',
});

/** A refusal the person can understand and act on. */
export class CoverError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'CoverError';
    this.status = status;
  }
}

/** The numbers are CoverError in contracts/claim-cover/src/lib.rs. */
const REFUSALS = {
  4: [409, 'we have not set aside enough test money to cover this right now'],
  6: [409, 'this cover already exists'],
  7: [409, 'this exact citation is already covered, or was shown to be wrong'],
  8: [409, 'you already have as many covers as one person may hold'],
  9: [409, 'this offer has expired. Check your draft again'],
  10: [409, 'someone else is already challenging this, or the cover is over'],
  11: [409, 'there is no open challenge here'],
  12: [409, 'this cover has ended'],
  14: [403, 'you cannot challenge your own cover'],
  15: [409, 'that challenge is no longer the open one. Look again before deciding'],
  18: [409, 'the time to reject this has run out. The hunter gets the bond back'],
};

/** Reads the contract's own error, which comes first in the text. Codes from
 * the money's contract appear further down and mean other things. */
export function refusal(err) {
  const text = String(err?.message || '');
  const code = /^HostError: Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (code && REFUSALS[code]) return new CoverError(...REFUSALS[code]);
  if (/balance is not sufficient|trustline entry is missing|Account not found/i.test(text)) return new CoverError(402, 'there is not enough test money in your account');
  return null;
}

const id = () => config.cover.contractId;
const bytesArg = (hex) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));

/** Off unless asked for, and never on any network but testnet. */
export function coverConfigured({ cover, networkPassphrase, demoOnly, platformSecret } = config) {
  return cover.enabled === true && networkPassphrase === Networks.TESTNET && !demoOnly
    && Boolean(platformSecret) && StrKey.isValidContract(cover.contractId);
}

let terms = null;
let askAgainAt = 0;

/**
 * The contract's fixed terms, or null when no payout stands behind anything:
 * switched off, unreachable, or a contract this server cannot act for. Every
 * amount shown to a person comes from here, never from our own settings.
 */
export async function coverTerms() {
  if (!coverConfigured()) return null;
  if (terms || Date.now() < askAgainAt) return terms;
  try {
    const raw = await simulateReadOnly('get_terms', [], id());
    const me = getAdminKeypair();
    const wrong = [
      !raw.approver || !Buffer.from(raw.approver).equals(me.rawPublicKey()) ? 'it does not accept our approvals' : null,
      raw.judge !== me.publicKey() ? 'we are not its judge' : null,
      config.usdc.sacId && raw.token !== config.usdc.sacId ? 'it uses different money than USDC_SAC_ID' : null,
    ].filter(Boolean);
    if (wrong.length) throw new Error(`COVER_CONTRACT_ID is not usable: ${wrong.join(', ')}`);
    terms = Object.freeze({
      fee: BigInt(raw.fee), cover: BigInt(raw.cover), reward: BigInt(raw.reward), bond: BigInt(raw.bond),
      days: Number(raw.cover_secs) / 86_400, judgeDays: Number(raw.judge_secs) / 86_400, judgeSecs: Number(raw.judge_secs),
      maxPerBuyer: Number(raw.max_live_per_buyer),
    });
  } catch (err) {
    askAgainAt = Date.now() + 30_000;
    logger.error({ err }, 'cover is switched on but unavailable; nothing is being offered');
  }
  return terms;
}

export async function getCoverOnChain(coverId) {
  const raw = await simulateReadOnly('get_cover', [u64Arg(coverId)], id());
  if (!raw) return null;
  const [challenge] = raw.challenge;
  return {
    buyer: raw.buyer,
    claimHash: Buffer.from(raw.claim).toString('hex'),
    expiresAt: Number(raw.expires_at),
    status: decodeStatus(raw.status),
    challenge: challenge ? { hunter: challenge.hunter, evidence: Buffer.from(challenge.evidence).toString('hex'), openedAt: Number(challenge.opened_at) } : null,
  };
}

export const getOwedOnChain = (address) => simulateReadOnly('get_owed', [addressArg(address)], id());
/** Anyone may trigger this; it only ever pays the person it is owed to. */
export const collectOnChain = (address) => invokeAsAdmin('collect', [addressArg(address)], id());
export const getPoolOnChain = () => simulateReadOnly('get_pool', [], id());

function buyArgs({ id: coverId, buyer, claimHash, validUntil }) {
  // Signing the same bytes gives the same signature, so it needn't be stored.
  const approval = signApproval(getAdminKeypair(), {
    networkPassphrase: config.networkPassphrase, contractId: id(), buyer, coverId, claimHash, validUntil,
  });
  return [addressArg(buyer), u64Arg(coverId), bytesArg(claimHash), u64Arg(validUntil), xdr.ScVal.scvBytes(approval)];
}
const challengeArgs = ({ coverId, hunter, hash }) => [addressArg(hunter), u64Arg(coverId), bytesArg(hash)];

/** An unsigned transaction for `address` to sign. The network tries it out
 * first, so whatever the contract would refuse is refused here, for free. */
async function forSigning(address, method, args) {
  try {
    const srv = getServer();
    const account = await withRetry(() => srv.getAccount(address), { ...RPC_READ_RETRY, attempts: 3, label: 'cover getAccount' });
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: config.networkPassphrase })
      .addOperation(new Contract(id()).call(method, ...args))
      .setTimeout(300)
      .build();
    const ready = await withRetry(() => srv.prepareTransaction(tx), { ...RPC_READ_RETRY, attempts: 3, label: `cover prepare(${method})` });
    return ready.toXDR();
  } catch (err) {
    throw refusal(err) ?? err;
  }
}

export const buyForSigning = (cover) => forSigning(cover.buyer, 'buy', buyArgs(cover));
export const challengeForSigning = (evidence) => forSigning(evidence.hunter, 'challenge', challengeArgs(evidence));

/** Relays only the exact call we prepared; we pay the network's fee. */
export const relayBuy = (signed, cover) => relayFeeBump(signed, 'cover/buy', 'buy', buyArgs(cover), id());
export const relayChallenge = (signed, evidence) => relayFeeBump(signed, 'cover/challenge', 'challenge', challengeArgs(evidence), id());

export const judgeOnChain = (coverId, decision, evidence) => invokeAsAdmin(decision, [u64Arg(coverId), bytesArg(evidence)], id());
export const expireOnChain = (coverId) => invokeAsAdmin('expire', [u64Arg(coverId)], id());
export const closeUnjudgedOnChain = (coverId) => invokeAsAdmin('close_unjudged', [u64Arg(coverId)], id());

/** Startup report only; coverTerms() is what decides whether cover is sold. */
export async function checkCoverContract({ fetchWasm = (c) => getServer().getContractWasmByContractId(c) } = {}) {
  if (!coverConfigured()) return;
  try {
    const mismatches = interfaceMismatches(await withRetry(() => fetchWasm(id()), { attempts: 3, timeoutMs: 15_000, label: 'read cover contract' }), COVER_INTERFACE);
    if (mismatches.length) logger.error({ mismatches }, 'COVER_CONTRACT_ID points at a different contract than this server expects');
  } catch (err) {
    logger.warn({ err }, 'could not read the cover contract to check its version');
  }
}
