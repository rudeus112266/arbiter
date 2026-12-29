import { Networks, Operation, TransactionBuilder, BASE_FEE } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getAdminKeypair, getServer, serializePlatformTx, RPC_READ_RETRY } from './stellarClient.js';
import { canHoldUsdc, usdcAsset } from './sponsor.js';
import { stroopsToUsdc } from './pricing.js';
import { store } from './store.js';
import { logger } from './logger.js';
import { withRetry, withTimeout } from './retry.js';

/**
 * Gives a new user test USDC to try the product with. On this testnet
 * deployment the platform key itself issues the test USDC, so a payment from
 * it mints money that is worth nothing.
 *
 * It must be impossible for this to pay out real USDC: it is off unless it
 * is asked for, the network is exactly testnet, AND the asset is one the
 * platform key issues — a real USDC issuer's key is never ours.
 */
export function faucetAllowed({ enabled, networkPassphrase, issuer, platformAddress, signerAddress }) {
  return enabled === true
    && networkPassphrase === Networks.TESTNET
    && Boolean(issuer)
    && issuer === platformAddress
    && issuer === signerAddress;
}

function signerAddress() {
  try {
    return getAdminKeypair().publicKey();
  } catch {
    return null; // no (or an unusable) PLATFORM_SECRET
  }
}

export function isFaucetEnabled() {
  return faucetAllowed({
    enabled: config.faucet.enabled,
    networkPassphrase: config.networkPassphrase,
    issuer: config.usdc.issuer,
    platformAddress: config.platformAddress,
    signerAddress: signerAddress(),
  });
}

export const faucetAmount = () => stroopsToUsdc(config.faucet.amountStroops).replace(/\.?0+$/, '');

export class FaucetError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'FaucetError';
    this.status = status;
  }
}

const claimKey = (address) => `faucet:claim:${address}`;
const dayKey = () => `faucet:day:${new Date().toISOString().slice(0, 10)}`;
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;

/**
 * Pays `address` once, ever. The caller has already proven they control it.
 * The claim is taken before anything is sent and given back only when the
 * payment definitely did not happen; if that can't be told, the claim stays,
 * because a second payment is worse than a support question.
 * Returns { hash, amount } or, when sent but not yet confirmed,
 * { hash, amount, pending: true }.
 */
export async function claimFaucet(address) {
  if (await store.get(claimKey(address))) throw alreadyClaimed();
  if (!(await canHoldUsdc(address))) {
    throw new FaucetError(400, 'this wallet is not set up for test USDC yet — finish onboarding first');
  }
  if (!(await store.setNX(claimKey(address), { claimedAt: Date.now() }))) throw alreadyClaimed();

  let outcome;
  try {
    // Counted after the checks above, so failed requests can't use up the
    // day for everyone else.
    if ((await store.incr(dayKey(), TWO_DAYS_MS)) > config.faucet.dailyMax) {
      throw new FaucetError(429, 'today\'s test USDC has all been given out — try again tomorrow');
    }
    outcome = await sendTestUsdc(address);
  } catch (err) {
    // Everything that throws here threw before a payment could exist.
    await releaseClaim(address);
    throw err;
  }

  if (outcome.status === 'failed') {
    await releaseClaim(address);
    logger.error({ address, hash: outcome.hash }, 'faucet payment failed on-chain');
    throw new FaucetError(503, 'the test USDC payment did not go through — try again shortly');
  }
  if (outcome.status === 'unknown') {
    logger.warn({ address, hash: outcome.hash }, 'faucet payment sent but not confirmed — claim kept');
    return { hash: outcome.hash, amount: faucetAmount(), pending: true };
  }
  return { hash: outcome.hash, amount: faucetAmount() };
}

const releaseClaim = (address) =>
  store.delete(claimKey(address)).catch((err) => logger.error({ err, address }, 'could not release an unpaid faucet claim'));

const alreadyClaimed = () => new FaucetError(409, 'this wallet has already received its test USDC');

/** Throws only if nothing was submitted. Otherwise { status: 'paid' |
 * 'failed' | 'unknown', hash }, where 'failed' is the network's own word. */
function sendTestUsdc(address) {
  return serializePlatformTx(async () => {
    const admin = getAdminKeypair();
    const srv = getServer();
    let hash;
    // Tried again only after the network refused the last one outright —
    // usually this RPC node hasn't yet seen the platform's previous
    // transaction and handed out a sequence number that is already used.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (attempt > 1) await new Promise((r) => setTimeout(r, config.settlementRecheckMs));
      const account = await withRetry(() => srv.getAccount(admin.publicKey()), { ...RPC_READ_RETRY, label: 'faucet getAccount' });
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.networkPassphrase })
        .addOperation(Operation.payment({ destination: address, asset: usdcAsset(), amount: stroopsToUsdc(config.faucet.amountStroops) }))
        .setTimeout(30)
        .build();
      tx.sign(admin);
      hash = tx.hash().toString('hex');
      try {
        const sent = await withTimeout(() => srv.sendTransaction(tx), 10_000, 'faucet sendTransaction');
        if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') continue; // refused: never entered a ledger
        const { status } = await withTimeout(() => srv.pollTransaction(hash, { attempts: 12 }), 15_000, 'faucet pollTransaction');
        if (status === 'SUCCESS') return { status: 'paid', hash };
        if (status === 'FAILED') return { status: 'failed', hash };
        return { status: 'unknown', hash };
      } catch (err) {
        logger.warn({ err, hash }, 'faucet payment: lost contact after sending');
        return { status: 'unknown', hash };
      }
    }
    return { status: 'failed', hash };
  });
}
