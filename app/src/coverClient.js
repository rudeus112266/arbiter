import { errorFromResponse, isNetworkError } from './errors.js';
import { pollUntil } from './pollUntil.js';

/**
 * Taking cover on a citation, and challenging one. No DOM. Every payment is
 * prepared by the server, signed here, and sent once; when a reply is lost we
 * ask what happened instead of paying again.
 */
export function createCoverClient({ session, loadAccount, backendUrl = '', fetchFn = (...a) => fetch(...a), sleep }) {
  const post = (path, body) => fetchFn(`${backendUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const postSignedIn = (path, body, options) => session.withSession((token) => post(path, { ...body, address: session.getAddress(), token }), options);

  async function read(res, fallback) {
    if (!res.ok) throw await errorFromResponse(res, fallback);
    return res.json();
  }

  /** Signs in and makes sure there is `amount` of test money, for free. */
  async function getReady(amount, onProgress) {
    onProgress('Opening your account…');
    if (!session.getAddress() && !(await session.restore())) await session.quickStart();
    const account = await loadAccount(session);
    const address = session.getAddress();
    let state = await account.load(address);
    if (!state.ready) {
      await account.setUp({ onProgress: () => onProgress('Setting up your account. This is free…') });
      state = await account.load(address);
    }
    if (Number(state.balance) >= Number(amount)) return;
    onProgress('Getting you some free test money…');
    const claim = await account.claimTestUsdc();
    if (claim.alreadyClaimed || !(await account.waitForFunds(address, state.balance))) {
      throw new Error(claim.alreadyClaimed ? 'your account has already had its free test money, and there is not enough left' : 'your test money has not arrived yet. Please try again in a minute');
    }
  }

  /** Resolves the server's answer, or null when the reply was lost or it
   * could not tell yet. */
  async function pay(path, xdr, fallback) {
    const { signedTxXdr } = await session.signTransaction(xdr);
    let res;
    try {
      res = await post(path, { xdr: signedTxXdr });
    } catch (err) {
      if (isNetworkError(err)) return null;
      throw err;
    }
    if (res.status >= 500) return null;
    const body = await read(res, fallback);
    return body.pending ? null : body;
  }

  const UNSURE = 'we sent it but have not seen it arrive. Look under “Yours” on the hunters’ page in a few minutes before trying again';

  async function takeCover(offer, { fee }, onProgress = () => {}) {
    await getReady(fee, onProgress);
    onProgress('Setting the money aside…');
    const cover = await read(await postSignedIn('/covers', { offer: offer.token, agreed: true }), 'we could not set this up');
    let paid = await pay(`/covers/${cover.id}/pay`, cover.xdr, 'the payment did not go through');
    if (paid) return paid;
    onProgress('No reply yet. Checking whether it went through…');
    await pollUntil(async () => {
      const now = await read(await fetchFn(`${backendUrl}/covers/${cover.id}`));
      if (now.status !== 'unpaid') paid = now;
      return Boolean(paid);
    }, { tries: 8, sleep });
    if (!paid) throw new Error(UNSURE);
    return paid;
  }

  async function challenge(id, evidence, { bond }, onProgress = () => {}) {
    await getReady(bond, onProgress);
    onProgress('Sending your challenge…');
    const started = await read(await postSignedIn(`/covers/${id}/challenge`, evidence), 'we could not send this');
    if (await pay(`/covers/${id}/challenge/${started.evidence}/pay`, started.xdr, 'your challenge did not go through')) return;
    onProgress('No reply yet. Checking whether it went through…');
    const seen = await pollUntil(async () => (await mine()).hunts.some((h) => h.id === id && h.result === 'open'), { tries: 8, sleep });
    if (!seen) throw new Error(UNSURE);
  }

  /** null when that would need a wallet's pop-up and `silent` is set. */
  async function mine({ silent = false } = {}) {
    const res = await postSignedIn('/covers/mine', {}, { silent });
    return res && read(res, 'we could not load yours');
  }

  const list = async () => read(await fetchFn(`${backendUrl}/covers`), 'we could not load the list');

  return { takeCover, challenge, mine, list };
}
