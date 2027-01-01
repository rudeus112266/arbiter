/**
 * Calls check() up to `tries` times, `delayMs` apart, until it returns true.
 * Errors from check() count as "not yet". Resolves true/false; never throws.
 * Used after a submit that failed or timed out on our side but may still
 * have landed on-chain (Horizon can answer after our timeout).
 */
export async function pollUntil(check, { tries = 4, delayMs = 3000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < tries; i += 1) {
    if (i > 0) await sleep(delayMs);
    try {
      if (await check()) return true;
    } catch {
      // treat as not-yet; try again
    }
  }
  return false;
}
