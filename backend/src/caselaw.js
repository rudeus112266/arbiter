import { config } from './config.js';
import { withRetry } from './retry.js';

/**
 * Harvard's Caselaw Access Project: published US opinions to about 2019,
 * free and without a key. Only the volume and page ever leave this server,
 * never the visitor's text.
 */
const MAX_BYTES = 30_000_000;

export function createArchive({ base = config.caselaw.baseUrl, fetchFn = fetch, retry = {} } = {}) {
  const get = (path) => withRetry(async () => {
    const res = await fetchFn(`${base}${path}`, { signal: AbortSignal.timeout(12_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw Object.assign(new Error(`case archive answered ${res.status}`), { status: res.status });
    if (Number(res.headers.get('content-length')) > MAX_BYTES) throw Object.assign(new Error('case archive file is too large'), { status: 413 });
    return res.json();
  }, { attempts: 2, timeoutMs: 13_000, baseDelayMs: 200, label: 'caselaw', ...retry });

  const volume = remember(60, async (key) => {
    const list = await get(`/${key}/CasesMetadata.json`);
    return list && list.map(({ name, name_abbreviation, decision_date, first_page, last_page, file_name, court, citations }) => (
      { name, name_abbreviation, decision_date, first_page, last_page, file_name, citations, court: { name: court?.name } }));
  });
  const opinion = remember(40, async (key) => {
    const doc = await get(key);
    if (!doc) throw new Error('case archive lists an opinion it does not have');
    return doc;
  });
  return {
    volume: (slug, vol) => volume(`${slug}/${Number(vol)}`),
    opinion: (slug, vol, entry) => opinion(`/${slug}/${Number(vol)}/cases/${entry.file_name}.json`),
    link: (slug, vol, entry) => `${base}/${slug}/${Number(vol)}/html/${entry.file_name}.html`,
  };
}

/** Keeps the last `max` answers; people asking at once share one download,
 * and a failure is forgotten. */
function remember(max, load) {
  const kept = new Map();
  return (key) => {
    const hit = kept.get(key) || load(key);
    kept.delete(key);
    kept.set(key, hit);
    if (kept.size > max) kept.delete(kept.keys().next().value);
    hit.catch(() => { if (kept.get(key) === hit) kept.delete(key); });
    return hit;
  };
}
