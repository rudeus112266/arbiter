/**
 * Free sandbox ask: no wallet, no payment. POST /oracle/sandbox, then poll
 * the job until it settles. fetchFn/sleepFn are injectable for tests.
 * Resolves to { outcome, answer, confidence, reason }; throws on API errors
 * or if the job hasn't settled within maxPolls (~60s by default: the backend
 * may retry a slow draft for ~45s before falling back).
 */
export async function askSandbox(question, { base = '', fetchFn = fetch, sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)), onProgress = () => {}, maxPolls = 120, pollMs = 500 } = {}) {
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
  const { statusUrl } = (await res.json().catch(() => null)) || {};
  if (typeof statusUrl !== 'string' || !statusUrl.startsWith('/oracle/')) throw new Error('unexpected response from the sandbox');

  for (let i = 0; i < maxPolls; i += 1) {
    const pollRes = await fetchFn(`${base}${statusUrl}`);
    const job = await pollRes.json().catch(() => null);
    if (!pollRes.ok) throw new Error(job?.error || `status check failed (${pollRes.status})`);
    if (!job) throw new Error('unexpected response from the sandbox');
    if (job.status === 'settled') {
      return { outcome: job.outcome, answer: job.answer ?? null, confidence: job.confidence ?? null, reason: job.reason ?? null };
    }
    onProgress(job.status === 'reconciling' ? 'Comparing the simulated answers…' : 'Simulated workers are answering…');
    await sleepFn(pollMs);
  }
  throw new Error('timed out waiting for a result');
}
