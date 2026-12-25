/**
 * Free sandbox ask: no wallet, no payment. POST /oracle/sandbox, then poll
 * the job until it settles. fetchFn/sleepFn are injectable for tests.
 * Resolves to { outcome, answer, confidence, reason }; throws on API errors
 * or if the job hasn't settled within maxPolls.
 */
export async function askSandbox(question, { base = '', fetchFn = fetch, sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)), onProgress = () => {}, maxPolls = 60, pollMs = 500 } = {}) {
  const q = String(question || '').trim();
  if (!q) throw new Error('type a question first');

  const res = await fetchFn(`${base}/oracle/sandbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: q }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `unexpected status ${res.status}`);
  }
  const { statusUrl } = await res.json();
  if (typeof statusUrl !== 'string' || !statusUrl.startsWith('/oracle/')) throw new Error('unexpected response from the sandbox');

  for (let i = 0; i < maxPolls; i += 1) {
    const job = await (await fetchFn(`${base}${statusUrl}`)).json();
    if (job.status === 'settled') {
      return { outcome: job.outcome, answer: job.answer ?? null, confidence: job.confidence ?? null, reason: job.reason ?? null };
    }
    onProgress(job.status === 'reconciling' ? 'Reconciling answers…' : 'Waiting for sandbox workers…');
    await sleepFn(pollMs);
  }
  throw new Error('timed out waiting for a result');
}
