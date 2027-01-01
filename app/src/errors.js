/** Readable text for anything a wallet, fetch or our own code can throw.
 * Wallet adapters reject with plain {code, message} objects, strings, or
 * nothing at all, so `err.message` alone can print "undefined". */
export function messageOf(err) {
  if (isNetworkError(err)) return "can't reach the server. Check your connection and try again.";
  if (err && err.code === -4) return 'you declined the request in your wallet.';
  const msg = typeof err === 'string' ? err : err?.message;
  return msg ? String(msg) : 'something went wrong. Please try again.';
}

/** fetch() rejects with a TypeError whose wording differs per browser. */
export function isNetworkError(err) {
  return err instanceof TypeError && /fetch|network|load failed/i.test(err.message);
}

/** The API's own `error` text, or a fallback when the body isn't JSON
 * (a proxy's HTML error page, an empty 502). */
export async function errorFromResponse(res, fallback) {
  const body = await res.json().catch(() => null);
  const err = new Error(typeof body?.error === 'string' ? body.error : `${fallback} (${res.status})`);
  err.status = res.status;
  err.body = body;
  return err;
}
