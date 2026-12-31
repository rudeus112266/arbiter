import { retryRead } from './retryRead.js';
import { errorFromResponse, isNetworkError } from './errors.js';
import { pollUntil } from './pollUntil.js';

/**
 * The user's on-chain account: does it exist, can it hold this server's USDC,
 * how much does it have, and the two free steps that get it ready (sponsored
 * setup, test USDC). No DOM; fetch and time are injectable for tests.
 */

/** An asset is its code AND issuer: anyone can issue something called "USDC". */
export function usdcAsset(config, env = import.meta.env || {}) {
  return {
    code: config?.usdc?.code || env.VITE_USDC_ASSET_CODE || 'USDC',
    issuer: config?.usdc?.issuer || env.VITE_USDC_ASSET_ISSUER || null,
  };
}

const MAX_RESUBMITS = 3;
const post = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function createAccount({
  session,
  asset,
  backendUrl = '',
  horizonUrl = 'https://horizon-testnet.stellar.org',
  fetchFn = (...a) => fetch(...a),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  /** { ready, balance }: ready means it can hold this server's USDC. */
  async function load(address) {
    // One lost reply must not end someone's first visit.
    const res = await retryRead(() => fetchFn(`${horizonUrl}/accounts/${address}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }), { tries: 4, sleep });
    if (res.status === 404) return { ready: false, balance: '0' };
    if (!res.ok) throw new Error(`the Stellar network did not answer (${res.status})`);
    const { balances = [] } = await res.json();
    // With no issuer from the server or the build, the code is all there is to go on.
    const line = balances.find((b) => b.asset_code === asset.code && (!asset.issuer || b.asset_issuer === asset.issuer));
    return { ready: Boolean(line), balance: line?.balance ?? '0' };
  }

  /** Opens the account and its USDC trustline, paid for by the platform.
   * Resolves once it is on-chain; throws with a reason the user can act on. */
  async function setUp({ onProgress = () => {} } = {}) {
    const address = session.getAddress();
    for (let resubmits = 0; ; resubmits += 1) {
      onProgress('Preparing your account…');
      const buildRes = await fetchFn(`${backendUrl}/sponsor/onboard/build`, post({ address }));
      if (!buildRes.ok) throw await errorFromResponse(buildRes, 'could not start the setup');
      const built = await buildRes.json();
      if (built.alreadyOnboarded) return;

      const { signedTxXdr } = await session.signTransaction(built.xdr);

      onProgress('Opening your account on the Stellar test network…');
      let failure;
      try {
        const res = await fetchFn(`${backendUrl}/sponsor/onboard/submit`, post({ xdr: signedTxXdr }));
        if (res.ok) return;
        failure = await errorFromResponse(res, 'the setup was not accepted');
      } catch (err) {
        if (!isNetworkError(err)) throw err;
        failure = err;
      }
      if (failure.status === 409 && failure.body?.retryable && resubmits < MAX_RESUBMITS) {
        onProgress('The network was busy. Trying again…');
        await sleep(500 * (resubmits + 1));
        continue;
      }
      // 4xx is a definite "no". Anything else may still have landed on-chain,
      // and a second attempt could never succeed then, so look first.
      if (failure.status >= 400 && failure.status < 500) throw failure;
      onProgress('No reply yet. Checking whether it went through…');
      if (await pollUntil(async () => (await load(address)).ready, { sleep })) return;
      throw failure;
    }
  }

  /** Resolves { amount }, { amount, pending: true } when the payment was sent
   * but is not confirmed yet, or { alreadyClaimed: true }. */
  async function claimTestUsdc() {
    const address = session.getAddress();
    const res = await session.withSession((token) => fetchFn(`${backendUrl}/sponsor/faucet`, post({ address, token })));
    if (res.status === 409) return { alreadyClaimed: true };
    if (!res.ok) throw await errorFromResponse(res, 'could not get test USDC');
    const { amount, pending } = await res.json();
    return res.status === 202 || pending ? { amount, pending: true } : { amount };
  }

  /** Waits for the balance to go above `before`. Resolves whether it did. */
  function waitForFunds(address, before) {
    return pollUntil(async () => Number((await load(address)).balance) > Number(before), { tries: 10, delayMs: 4_000, sleep });
  }

  return { load, setUp, claimTestUsdc, waitForFunds };
}

/** "12.5000000" -> "12.50"; keeps more digits only when they matter. */
export function formatUsdc(amount) {
  const [whole, frac = ''] = String(amount ?? '0').split('.');
  return `${whole || '0'}.${frac.replace(/0+$/, '').padEnd(2, '0')}`;
}
