import { locateQuote, closestPassage, quotePieces, passage, tooManyQuotes } from './citations.js';
import { createUkCases } from './ukCases.js';
import { logger } from './logger.js';
import { currentCover } from './claims.js';
import { makeOffer } from './covers.js';

/**
 * Checks the UK cases in a draft. Three answers:
 *   match    — the case is at that citation, under that name, with those words
 *   mismatch — the source contradicts the draft
 *   unknown  — we could not check it, or not cleanly. A case we cannot find
 *              is always this: many real judgments were never published online
 * Whether a case supports the point it is cited for is never judged here.
 */
export const MAX_CASES = 12;

const DIVISION = { admin: 'admin', ch: 'ch', comm: 'comm', fam: 'fam', kb: 'kb', qb: 'qb', tcc: 'tcc', pat: 'pat', ipec: 'ipec', admlty: 'admlty', scco: 'costs', costs: 'costs' };
const CHAMBER = { iac: 'iac', aac: 'aac', lc: 'lc', tcc: 'tcc' };
const FIRST_TIER = { tc: 'tc', grc: 'grc' };
const PLAIN = { UKSC: 'uksc', UKPC: 'ukpc', 'EWCA CIV': 'ewca/civ', 'EWCA CRIM': 'ewca/crim', EWCOP: 'ewcop', EWFC: 'ewfc' };
const NOT_HELD = { UKHL: 'House of Lords judgments', UKAIT: 'Asylum and Immigration Tribunal decisions', UKIAT: 'Immigration Appeal Tribunal decisions', CSIH: 'Scottish judgments', CSOH: 'Scottish judgments', NICA: 'Northern Irish judgments', EWCA: 'this kind of citation' };

function whereIs(court, suffix) {
  const c = court.toUpperCase().replace(/\s+/g, ' ');
  const s = (suffix || '').toLowerCase();
  if (c === 'EWFC' && s === 'b') return { path: 'ewfc/b' };
  if (c === 'EWCOP' && /^t[123]$/.test(s)) return { path: `ewcop/${s}` };
  if (PLAIN[c]) return { path: PLAIN[c] };
  if (NOT_HELD[c]) return { why: `We cannot look up ${NOT_HELD[c]}` };
  if (c === 'EWHC') return DIVISION[s] ? { path: `ewhc/${DIVISION[s]}` } : { why: 'Add the court’s division, such as (Admin), and we can look it up' };
  if (c === 'UKUT') return s && !CHAMBER[s] ? { why: `We cannot look up (${suffix}) decisions` } : { path: `ukut/${CHAMBER[s] || 'iac'}`, guessed: !s };
  return FIRST_TIER[s] ? { path: `ukftt/${FIRST_TIER[s]}` } : { why: 'We cannot look up this First-tier Tribunal decision' };
}

const NEUTRAL = /\[(\d{4})\]\s*(UKSC|UKPC|UKHL|EWCA\s+Civ|EWCA\s+Crim|EWCA|EWHC|UKUT|UKAIT|UKIAT|EWCOP|EWFC|CSIH|CSOH|UKFTT|NICA)\s*(\d{1,5})\b(?:\s*\(([A-Za-z]{1,8}|T[123])\))?/gi;
const REPORT = /(?:\[(?:18|19|20)\d{2}\]|\((?:18|19|20)\d{2}\))\s*(?:\d{1,3}\s+)?(?:AC|WLR|QB|KB|Ch|Fam|All\s?ER(?:\s?\(D\))?|Imm\s?AR|INLR|EHRR|ECR|FLR|HLR|LGR|ICR|IRLR|Cr\s?App\s?R)\s+\d{1,5}\b/g;
const SMALL = new Set(['of', 'the', 'and', '&', 'for', 'on', 'application', 'ex', 'p', 'parte', 'v', 'v.', 'vs', 'others', 'another', 'ors', 'anor', 'by', 'his', 'her', 'litigation', 'friend', 'to', 'in', 're', 'a']);

/** Walks back from the citation over the words of the case's name. */
function nameBefore(text) {
  let rest = text.replace(/[\s,]+$/, '');
  let name = '';
  while (rest && name.length < 220) {
    const group = /\([^()]{1,120}\)\s*$/.exec(rest);
    const word = group || /\S+\s*$/.exec(rest);
    if (!word) break;
    const w = word[0].trim();
    if (!group) {
      if (/[.;:!?”"]$/.test(w) && !/^(?:v\.|No\.|Ltd\.|Co\.|[A-Z]\.)$/.test(w)) break;
      if (!/^[\p{Lu}\d(‘'’]/u.test(w) && !SMALL.has(w.toLowerCase())) break;
    }
    name = `${w} ${name}`;
    rest = rest.slice(0, word.index);
  }
  name = name.trim().replace(/^.*\b(?:Tribunal|Court|Appeal|Lords|Council)\s+in\s+(?!re\b)/, '').replace(/^[^(]*?(?:,|\band)\s+in\s+(?!re\b)(?=\p{Lu})/u, '');
  // Lead-ins and stray joining words are not part of a name.
  for (let prev; prev !== name;) {
    prev = name;
    name = name.replace(/^(?:In(?!\s+re\b)|See(?:\s+also)?|As|Per|Under|Following|Applying|Cf|But|And|The(?=\s+\p{Ll})|(?:of|the|and|for|on|by|to|in(?!\s+re\b)|a|application|others|v)(?=\s))\s*,?\s+/u, '');
  }
  return /\p{Lu}/u.test(name) ? name : null;
}

export function findUkCitations(text) {
  const all = [];
  for (const m of text.matchAll(NEUTRAL)) {
    all.push({ start: m.index, end: m.index + m[0].length, label: m[0].replace(/\s+/g, ' '), year: m[1], number: Number(m[3]), ...whereIs(m[2], m[4]), also: [] });
  }
  for (const m of text.matchAll(REPORT)) all.push({ start: m.index, end: m.index + m[0].length, label: m[0].replace(/\s+/g, ' '), report: true, also: [] });
  all.sort((a, b) => a.start - b.start);
  const cites = [];
  for (const c of all) {
    const prev = cites.at(-1);
    if (prev && /^[\s,;]*$/.test(text.slice(prev.end, c.start)) && (c.report || prev.report)) {
      // One case, printed in several places: look up the neutral citation.
      const keep = prev.report && !c.report ? c : prev;
      const other = keep === c ? prev : c;
      cites[cites.length - 1] = { ...keep, start: prev.start, end: c.end, name: prev.name, also: [...prev.also, other.label] };
      continue;
    }
    cites.push({ ...c, name: nameBefore(text.slice(Math.max(prev?.end ?? 0, c.start - 260), c.start)), before: text.slice(Math.max(prev?.end ?? 0, c.start - 260), c.start), why: c.report ? 'We cannot look up law reports. Add the neutral citation if it has one' : c.why });
  }
  for (const c of cites) {
    const pin = /^,?\s*(?:at\s+)?(?:\[(\d{1,4})\]|(?:at\s+)?para(?:graph|s)?\.?\s*(\d{1,4}))/i.exec(text.slice(c.end, c.end + 40));
    c.pin = pin ? pin[1] || pin[2] : null;
    c.pins = pin ? [[Number(c.pin), Number(c.pin)]] : [];
    if (pin) c.end += pin[0].length;
    // "[1]-[3]", "[12] and [14]", "paras 5 to 7", but not the year of the next citation.
    for (let m; pin && (m = /^\s*(-|–|—|to\b|and\b|&|,)\s*(?:\[(\d{1,3})\]|(\d{1,3})\b(?!\s*[\])]))/.exec(text.slice(c.end, c.end + 20)));) {
      const n = Number(m[2] || m[3]);
      if (/^[-–—t]/.test(m[1])) c.pins.at(-1)[1] = n;
      else if (m[2]) c.pins.push([n, n]);
      else break;
      c.end += m[0].length;
    }
  }
  return cites;
}

export function readUkDraft(text) {
  const cites = findUkCitations(text).map((c) => ({ ...c, quotes: [] }));
  let loose = 0;
  const seen = [];
  const quotes = [...text.matchAll(/“([^“”]{1,2000})”|"([^"]{1,2000})"|(?<![\p{L}\p{N}])[‘']((?:[^‘’']|[’'](?=\p{L})){1,2000})[’'](?!\p{L})/gu)];
  for (const q of quotes) {
    const words = (q[1] ?? q[2] ?? q[3]).trim();
    const from = q.index;
    const to = from + q[0].length;
    // One or two words in quotation marks are usually a term, not a quotation.
    if (words.split(/\s+/).length < 3 || seen.some(([a, b]) => from >= a && to <= b)) continue;
    seen.push([from, to]);
    const prev = cites.findLast((c) => c.end <= from);
    const next = cites.find((c) => c.start >= to);
    const after = text.slice(to, next?.start ?? to + 60);
    // "…" at [47], or a paragraph reference straight after: the case before.
    const pointsBack = /^[\s,.(]*(?:at\s+)?(?:\[\d{1,4}\]|para)/i.test(after);
    const sameSentence = prev && !/[.;!?][”"’')\]]?\s+(?:\p{Lu}|$)|\n\s*\n/u.test(text.slice(prev.end, from));
    const nextTouches = next && !/[.;!?][”"’')]?\s+\p{Lu}.*[.;!?]\s|\n\s*\n/su.test(after);
    const owner = (sameSentence || pointsBack) && prev ? prev : nextTouches ? next : null;
    if (owner) owner.quotes.push(words);
    else loose += 1;
  }
  return { cites, loose };
}

const DROP = new Set(['the', 'of', 'and', 'for', 'on', 'application', 'r', 'v', 'ex', 'p', 'parte', 'others', 'another', 'ors', 'anor', 'ltd', 'limited', 'plc', 'llp', 'co', 'cg', 'a', 'in', 're', 'by', 'to', 'no']);
const tokens = (s) => s.replace(/\bSSHD\b/g, 'Secretary of State for the Home Department').replace(/\bSSWP\b/g, 'Secretary of State for Work and Pensions')
  .replace(/\bECO\b/g, 'Entry Clearance Officer').replace(/\bLBC\b/g, 'London Borough Council').normalize('NFKD').toLowerCase().replace(/[’'.]/g, '')
  .split(/[^\p{L}\p{N}]+/u).filter((t) => t && !DROP.has(t));
const FILLER = new Set(['london', 'borough', 'council', 'city', 'royal']);

const OFFICIAL = new Set(['secretary', 'state', 'home', 'department', 'entry', 'clearance', 'officer', 'court', 'tribunal', 'magistrates', 'minister', 'attorney', 'general', 'work', 'pensions', 'crown', 'director', 'public', 'prosecutions', 'hmrc', 'revenue', 'customs', 'commissioners', ...FILLER]);

/** Is the real party named anywhere just before the citation? Then we have
 * probably misread the draft, and must not call it a different case. */
function namedNearby(before, known) {
  const near = new Set(tokens(before));
  return known.some((k) => tokens(k.replace(/\([^)]*\)/g, ' ').trim() || k).some((t) => !OFFICIAL.has(t) && near.has(t)));
}

/** 'yes', 'part' (one side only) or 'no'. */
export function compareNames(draft, known) {
  const have = new Set(known.flatMap(tokens));
  const single = !/\s+v\.?\s+/i.test(draft);
  const sides = draft.split(/\s+v\.?\s+/i).map((side) => {
    // "MY (refusal of human rights claim) Pakistan": the name comes first.
    const head = side.replace(/^R\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/, '$1').replace(/^on the application of\s+/i, '');
    // Tribunal names carry on after the topic with a country: "MY (topic) Pakistan".
    const outside = tokens(single && head.indexOf('(') > 0 ? head.slice(0, head.indexOf('(')) : head.replace(/\([^)]*\)/g, ' '));
    const words = (outside.length ? outside : tokens(head)).filter((t) => !FILLER.has(t));
    return words.length > 0 && words.filter((w) => have.has(w)).length > words.length / 2;
  });
  // Initials repeat, so HA (Iraq) and HA (Nigeria) are told apart by country.
  const marks = (s) => [...s.matchAll(/\((\p{Lu}\p{Ll}+)\)/gu)].map((m) => m[1]);
  const mine = marks(draft);
  const theirs = known.flatMap(marks);
  if (sides.every(Boolean) && mine.length && theirs.length && !mine.some((x) => theirs.includes(x))) return 'part';
  // The tribunal often lists only the appellant, and the other side is then
  // the government. Any other name there is one we have not seen.
  if (sides[0] && known.every((k) => !/\s+v\.?\s+/i.test(k))) {
    return sides.every(Boolean) || single || tokens(draft.split(/\s+v\.?\s+/i).slice(1).join(' ')).some((t) => OFFICIAL.has(t)) ? 'yes' : 'part';
  }
  if (sides.every(Boolean)) return 'yes';
  return sides.some(Boolean) ? 'part' : 'no';
}

const paraAt = (paras, at) => paras.findLast((p) => p.at <= at)?.num ?? null;

export function checkUkQuote(quote, { text, paras }) {
  const span = locateQuote(quote, text);
  if (span) {
    const para = paraAt(paras, span.start);
    const found = { quote, para, passage: passage(text, span) };
    const negated = /\b(not|no|never|cannot|nor|without|neither)\s+$/i.exec(text.slice(Math.max(0, span.start - 12), span.start));
    if (negated) return { ...found, status: 'unknown', note: `The judgment says “${negated[1]}” right before these words` };
    return { ...found, status: 'match', note: span.altered ? 'In the judgment, with the changes your quote marks' : 'In the judgment, word for word' };
  }
  if (!text) return { quote, status: 'unknown', note: 'The judgment’s text is not available to us' };
  const near = closestPassage(quote, text);
  if (near && near.score >= 0.6) return { quote, status: 'unknown', para: paraAt(paras, near.start), note: 'The wording is different. This is the closest passage', passage: passage(text, near, 60) };
  if (quotePieces(quote).join('').length < 20) return { quote, status: 'unknown', note: 'We did not find these words' };
  return { quote, status: 'mismatch', note: 'These words are not in the judgment' };
}

export async function checkUkCitation(cite, cases) {
  const out = { citation: cite.label, also: cite.also, name: cite.name, status: 'unknown', headline: cite.why, source: null, quotes: [] };
  if (cite.why) return out;
  const doc = await cases.find(cite);
  if (!doc) return { ...out, headline: 'Not found in the public archive. It may still be real: not every judgment is published there' };
  out.source = { name: doc.names[0], url: doc.url };
  if (!cite.name) return { ...out, headline: `This citation is ${doc.names[0]}. Add the case name to your draft so we can compare` };
  let same = compareNames(cite.name, doc.names);
  if (same === 'no' && namedNearby(cite.before || cite.name, doc.names)) same = 'part';
  // Each chamber numbers its own decisions, so ours may be the wrong one.
  if (same === 'no' && cite.guessed) return { ...out, source: null, headline: 'Add the chamber, such as (IAC) or (AAC), and we can look it up' };
  if (same === 'no') return { ...out, status: 'mismatch', headline: `This citation belongs to a different case: ${doc.names[0]}` };
  out.quotes = cite.quotes.map((q) => checkUkQuote(q, doc));
  const doubts = [];
  if (same === 'part') doubts.push(`Check the name. The archive calls it ${doc.names[0]}`);
  if (cite.pin && doc.paras.length) {
    if (!doc.paras.some((p) => p.num === cite.pin)) doubts.push(`We found no paragraph ${cite.pin}`);
    else {
      const at = out.quotes.filter((q) => q.status === 'match' && q.para);
      if (at.length && at.every((q) => !cite.pins.some(([a, b]) => Number(q.para) >= a && Number(q.para) <= b))) doubts.push(`The words are in paragraph ${at[0].para}, not ${cite.pin}`);
    }
  }
  if (out.quotes.some((q) => q.status === 'mismatch')) return { ...out, status: 'mismatch', wrongQuote: true, headline: 'The case is real, but a quote is not in it' };
  if (doubts.length) return { ...out, headline: doubts.join('. ') };
  if (out.quotes.some((q) => q.status === 'unknown')) return { ...out, headline: 'The case is real. Check the quote' };
  return { ...out, status: 'match', headline: out.quotes.length ? 'This case exists and contains these words' : 'This case exists' };
}

/**
 * What we would put money behind: the archive's own name for the case, never
 * the draft's version of it, and no year, because a neutral citation's year is
 * not always the year of the decision. Without the chamber, the same number
 * can be two cases, so then there is no offer.
 */
const offerFor = (cite, found) => (cite.guessed ? undefined
  : makeOffer({ ...cite, name: found.source.name }, { ...found, verdict: 'backed', withoutYear: true }));

let defaultCases;
export async function checkUkDraft(text, cases = (defaultCases ??= createUkCases()), now = new Date()) {
  const { cites, loose } = readUkDraft(text);
  const refused = tooManyQuotes(cites);
  if (refused) return refused;
  const cover = await currentCover();
  const results = await Promise.all(cites.slice(0, MAX_CASES).map(async (cite) => {
    try {
      const found = await checkUkCitation(cite, cases);
      return cover.live && found.status === 'match' ? { ...found, offer: offerFor(cite, found) } : found;
    } catch (err) {
      logger.warn({ err }, 'UK citation could not be checked');
      return { citation: cite.label, also: cite.also, name: cite.name, status: 'unknown', headline: 'The archive did not answer. Try again', source: null, quotes: [] };
    }
  }));
  return { cover, checkedAt: now.toISOString(), cases: results, skipped: Math.max(0, cites.length - MAX_CASES), unattributedQuotes: loose };
}
