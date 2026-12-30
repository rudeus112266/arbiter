import { config } from './config.js';
import { withRetry } from './retry.js';

/**
 * UK judgments, one at a time, as someone asks about them: the National
 * Archives' Find Case Law, and the Upper Tribunal's own site for immigration.
 * Bulk searching there needs a licence; this never searches. Only the
 * citation leaves this server, never the visitor's text.
 */
const MAX_BYTES = 15_000_000;
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
const decode = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, d, h, n) => {
  if (n) return entities[n.toLowerCase()] ?? all;
  const code = d ? Number(d) : parseInt(h, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
});
const plain = (s) => decode(s.replace(/<(?:\/?(?:p|br|div|li|tr|td|h\d|level|paragraph|subparagraph|num|content|intro)\b)[^>]*>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ');

/** Find Case Law's XML: the name, the citation, and text with paragraph numbers. */
export function readXml(xml) {
  const name = decode(/<FRBRname value="([^"]*)"/.exec(xml)?.[1] || '');
  const cite = /<uk:cite[^>]*>([^<]*)/.exec(xml)?.[1] || '';
  const body = xml.slice(Math.max(0, xml.indexOf('<judgmentBody')));
  let text = '';
  const paras = [];
  for (const part of body.split(/(?=<num\b)/)) {
    const num = /^<num\b[^>]*>(.*?)<\/num>/s.exec(part);
    const label = num && /^\s*\[?(\d{1,4})[.\]]?\s*$/.exec(plain(num[1]))?.[1];
    if (label) paras.push({ at: text.length, num: label });
    text += `${plain(num ? part.slice(num[0].length) : part)} `;
  }
  return { names: [name], cite, text, paras };
}

export function readTribunalPage(html) {
  const field = (label) => decode(new RegExp(`${label}:</span>\\s*<span[^>]*>\\s*([^<]*)`).exec(html)?.[1] || '').trim();
  const at = html.indexOf('<div class="decision-inner">');
  return { names: [field('Case title'), field('Appellant name')].filter(Boolean), cite: /<h1>([^<]*)/.exec(html)?.[1] || '', text: at < 0 ? '' : plain(html.slice(at)), paras: [] };
}

export function createUkCases({ archiveUrl = config.ukCases.archiveUrl, tribunalUrl = config.ukCases.tribunalUrl, fetchFn = fetch } = {}) {
  const get = (url) => withRetry(async () => {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'arbiter-citation-check' } });
    if (res.status === 404) return null;
    if (!res.ok) throw Object.assign(new Error(`UK archive answered ${res.status}`), { status: res.status });
    const text = await res.text();
    if (text.length > MAX_BYTES) throw Object.assign(new Error('UK judgment is too large'), { status: 413 });
    return text;
  }, { attempts: 2, timeoutMs: 16_000, baseDelayMs: 300, label: 'uk case' });

  const sameNumber = (doc, year, number) => {
    const m = /\[(\d{4})\]\s*[A-Za-z ]+?(\d+)/.exec(doc.cite);
    return Boolean(m) && m[1] === year && Number(m[2]) === number;
  };
  async function load({ path, year, number }) {
    const url = `${archiveUrl}/${path}/${year}/${number}`;
    const tries = [[url, `${url}/data.xml`, readXml]];
    if (path === 'ukut/iac') {
      const n = String(number).padStart(5, '0');
      const slugs = Number(year) < 2018 ? [`${year}-ukut-${number}`] : [`${year}-ukut-${n}`, `${year}-ukut-${n}-iac`, `${year}-ukut-${number}`];
      tries.unshift(...slugs.map((s) => [`${tribunalUrl}/utiac/${s}`, `${tribunalUrl}/utiac/${s}`, readTribunalPage]));
    }
    for (const [link, from, read] of tries) {
      const raw = await get(from);
      const doc = raw && read(raw);
      if (doc && doc.names[0] && sameNumber(doc, year, number)) return { ...doc, url: link };
    }
    return null;
  }

  const kept = new Map();
  return {
    find(where) {
      const key = `${where.path}/${where.year}/${where.number}`;
      const hit = kept.get(key) || load(where);
      kept.delete(key);
      kept.set(key, hit);
      if (kept.size > 40) kept.delete(kept.keys().next().value);
      hit.catch(() => { if (kept.get(key) === hit) kept.delete(key); });
      return hit;
    },
  };
}
