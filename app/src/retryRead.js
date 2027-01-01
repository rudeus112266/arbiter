/**
 * Retries a read from the public network service. Its servers aren't always
 * in step, so one can briefly not know an account another has just created.
 * Only for reads made before anything is signed: never wrap a submission.
 */
export async function retryRead(read, { tries = 5, delayMs = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (err) {
      const passing = /account not found|failed to fetch|fetch failed|network ?error|load failed|timeout|timed out|status code (429|5\d\d)/i.test(err?.message || '');
      if (!passing || attempt >= tries) throw err;
      await sleep(delayMs);
    }
  }
}
