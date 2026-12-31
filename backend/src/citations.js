import { readFileSync } from 'node:fs';
import { loadOverruled, findOverruled, describeOverruled } from './overruled.js';

/**
 * Reads legal citations out of a draft and judges each one against the
 * opinion itself. Pure: `archive` (see caselaw.js) does the fetching.
 *
 * Money stands behind a 'backed' verdict, so every doubt goes the other way:
 *   broken   — the source contradicts the draft
 *   declined — not checkable, or not clean enough to put money on
 *   backed   — case, name, year and every quoted word were found, and the case
 *              is not listed as overruled
 */
const REPORTERS = JSON.parse(readFileSync(new URL('./data/reporters.json', import.meta.url), 'utf8'));
const OVERRULED = loadOverruled();
const reporterKey = (s) => s.replace(/\s/g, '').replace(/[’‘]/g, "'").toLowerCase();

const NAME = String.raw`[\p{Lu}\d][\p{L}\d.'’&,/\- ]{0,120}?`;
const VERSUS = new RegExp(String.raw`(${NAME})\s+vs?\.\s+(${NAME}),?\s*$`, 'u');
const SINGLE = new RegExp(String.raw`((?:In re|Ex parte|(?:In the )?Matter of)\s+${NAME}),?\s*$`, 'u');
const LEAD_IN = /^(?:(?:but|and|see|also|in|under|as|e\.g\.|cf\.|accord|quoting|citing|both|then|the court in),?\s+)+/i;

export function findCitations(text) {
  const found = [];
  const volumes = /\b(\d{1,4})\s+(?=[A-Z])/g;
  let m;
  while ((m = volumes.exec(text))) {
    const rest = /([A-Z][\w.'’]*(?:\s+[A-Z\d][\w.'’]*){0,4}?)\s+(\d{1,8})\b/y;
    rest.lastIndex = volumes.lastIndex;
    let hit = rest.exec(text);
    // The shortest match may stop inside a name like "F. Supp. 3d".
    for (let words = 1; hit && !(reporterKey(hit[1]) in REPORTERS) && words < 5; words += 1) {
      const longer = new RegExp(String.raw`([A-Z][\w.'’]*(?:\s+[A-Z\d][\w.'’]*){${words}})\s+(\d{1,8})\b`, 'y');
      longer.lastIndex = volumes.lastIndex;
      hit = longer.exec(text) || hit;
    }
    if (!hit || !(reporterKey(hit[1]) in REPORTERS)) continue;
    let end = volumes.lastIndex + hit[0].length;
    const tail = /^(?:,\s*(\d{1,5})\b(?!\s+[A-Z])(?:\s*[-–]\s*\d{1,5})?)?(?:,\s*\d{1,5}\b(?!\s+[A-Z])(?:\s*[-–]\s*\d{1,5})?)*\s*(?:\(([^()]{0,60}?)\b(\d{4})\))?(\s*\([^()]{0,60}(?:dissent|concur)[^()]{0,40}\))?/i.exec(text.slice(end, end + 260));
    end += tail[0].length;
    const lead = text.slice(Math.max(found.at(-1)?.end ?? 0, m.index - 260), m.index);
    const last = found.at(-1);
    if (last && /^\s*[,;]?\s*$/.test(text.slice(last.end, m.index)) && !last.year) {
      // "410 U.S. 113, 93 S. Ct. 705 (1973)": one case, printed twice.
      last.parallels.push(`${m[1]} ${hit[1]} ${hit[2]}`);
      Object.assign(last, { end, year: tail[3] || null, separateOpinion: Boolean(tail[4]) });
      volumes.lastIndex = end;
      continue;
    }
    const pair = VERSUS.exec(lead);
    const single = pair ? null : SINGLE.exec(lead);
    const parties = pair ? [firstParty(pair[1]), pair[2].trim()] : single ? [single[1].trim()] : [];
    // Where the name itself begins, not the prose the pattern ran back over.
    const nameAt = pair ? pair.index + Math.max(0, pair[1].lastIndexOf(parties[0])) : single ? single.index : lead.length;
    const start = m.index - (lead.length - nameAt);
    found.push({
      start,
      end,
      volume: m[1],
      reporter: hit[1].replace(/\s+/g, ' '),
      slugs: REPORTERS[reporterKey(hit[1])],
      page: hit[2],
      parallels: [],
      pin: tail[1] || null,
      year: tail[3] || null,
      separateOpinion: Boolean(tail[4]),
      name: parties.join(' v. ') || null,
      parties,
    });
    volumes.lastIndex = end;
  }
  return found.map((c, i) => ({ ...c, saidOverruled: saysOverruled(text.slice(Math.max(0, c.start - 80), c.start), text.slice(c.end, Math.min(c.end + 200, found[i + 1]?.start ?? Infinity))) }));
}

/** Does the draft itself call the case overruled: "overruling Plessy v. …", or
 * "…, 163 U.S. 537 (1896), overruled by …"? */
function saysOverruled(before, after) {
  if (/\boverrul(?:ed|ing|es)\s+(?:in part\s+)?$/i.test(before) && !/\b(?:not|never|without)\s+(?:\w+\s+)?overrul\w+\s+(?:in part\s+)?$/i.test(before)) return true;
  const rest = after.split(/[.;]\s+[A-Z“"]/)[0];
  const m = /^[\s,(]*overruled\b|\b(?:was|were|is|been|since|later|now)\s+(?:\w+\s+)?overruled\b|\bno longer good law\b/i.exec(rest);
  return Boolean(m) && !/\b(?:not|never|nor|if|whether|unless)\b|n[’']t\b/i.test(rest.slice(0, m.index + m[0].length));
}

const JOINING = new Set(['of', 'the', 'and', '&', 'for', 'ex', 'rel.', 'rel', 'de', 'la', 'du', 'von', 'van', 'et', 'al.', 'in', 'on', 'to', 'at']);

/** Walks back from the "v.": "the Court held in Roe" → "Roe". */
function firstParty(s) {
  const kept = [];
  for (const word of s.trim().split(/\s+/).reverse()) {
    if (/^\p{Ll}/u.test(word) && !JOINING.has(word)) break;
    if (kept.length && /\p{Ll}{4,}\.$/u.test(word) && !/^\p{Lu}/u.test(word)) break;
    if (kept.length && /^(?:\d+|Id|Ibid)\.$/.test(word)) break;
    kept.unshift(word);
  }
  while (kept.length > 1 && /^\p{Ll}/u.test(kept[0])) kept.shift();
  return kept.join(' ').replace(LEAD_IN, '').replace(/,$/, '');
}

/** Attaches each quotation to the citation it belongs to: the one before it
 * in the same sentence, otherwise the next one. */
export function readDraft(text) {
  const cites = findCitations(text).map((c) => ({ ...c, quotes: [] }));
  const loose = [];
  for (const q of text.matchAll(/“([^“”]{1,2000})”|"([^"]{1,2000})"/g)) {
    const words = (q[1] ?? q[2]).trim();
    const from = q.index;
    const to = from + q[0].length;
    if (cites.some((c) => from >= c.start && to <= c.end)) continue;
    const prev = cites.findLast((c) => c.end <= from);
    const next = cites.find((c) => c.start >= to);
    const sameSentence = prev && !/[.;!?]["”)]?\s|\n\s*\n/.test(text.slice(prev.end, from));
    const nextIsFar = next && /\n\s*\n/.test(text.slice(to, next.start));
    const after = text.slice(to, next?.start ?? to + 120);
    const short = /^[^“"]{0,80}?\b(\d{1,4})\s+[A-Z][\w. ]{0,20}?\s+at\s+\d/.exec(after);
    if (short) {
      const cited = cites.findLast((c) => c.end <= from && c.volume === short[1]);
      (cited ? cited.quotes : loose).push(words);
      continue;
    }
    if (prev && /^[\s.,;]*(?:Id\.|Ibid)/i.test(after)) { prev.quotes.push(words); continue; }
    const owner = sameSentence ? prev : (next && !nextIsFar ? next : prev);
    (owner ? owner.quotes : loose).push(words);
  }
  return { cites, loose };
}

const STOP = new Set(['the', 'of', 'and', 'inc', 'co', 'corp', 'ltd', 'llc', 'et', 'al', 'for', 'in', 're', 'ex', 'parte', 'rel', 'matter', 'no', 'a', 'an']);
const SHORT = {
  bd: 'board', educ: 'education', dept: 'department', govt: 'government', assn: 'association', commn: 'commission', commr: 'commissioner',
  natl: 'national', intl: 'international', cnty: 'county', cty: 'county', univ: 'university', mfg: 'manufacturing', sch: 'school', dist: 'district',
  hosp: 'hospital', ins: 'insurance', ry: 'railway', rr: 'railroad', elec: 'electric', fed: 'federal', bros: 'brothers', sys: 'systems', servs: 'services',
};
const nameTokens = (s) => s.replace(/\bU\.\s?S\.(?:A\.)?/g, 'United States').normalize('NFKD').toLowerCase()
  .replace(/['’.]/g, '').split(/[^a-z0-9]+/).filter((t) => t && !STOP.has(t)).map((t) => SHORT[t] || t);

/** How many of the cited parties are on their own side of the case. More
 * than half of a party's words must be there: "Board of Trustees" is not
 * "Board of Education", and Smith is not Smithson. */
function partiesFound(parties, entry) {
  const sides = (name) => String(name || '').split(/\s+v\.?\s+/i).map((x) => new Set(nameTokens(x)));
  const full = sides(entry.name);
  const brief = sides(entry.name_abbreviation);
  const fits = (party, i) => [full[i], brief[i]].some((side) => {
    const words = nameTokens(party);
    return side && words.length > 0 && words.filter((w) => side.has(w)).length > words.length / 2;
  });
  if (parties.length === 1) return Number([0, 1].some((i) => fits(parties[0], i)));
  const count = (order) => parties.filter((p, i) => fits(p, order[i])).length;
  return Math.max(count([0, 1]), count([1, 0]));
}

// ---- quotations ------------------------------------------------------

const isWordChar = (c) => /[\p{L}\p{N}]/u.test(c);

/** Remembers the latest answer: every quote from one case searches the same
 * long judgment, and preparing it is the slow part. */
function lastResult(fn) {
  let key;
  let value;
  return (text) => {
    if (text !== key) { value = fn(text); key = text; }
    return value;
  };
}

/** Quotes checked per paste. Each one is a search through a whole judgment. */
export const MAX_QUOTES = 30;
export const tooManyQuotes = (cites) => (cites.reduce((n, c) => n + c.quotes.length, 0) > MAX_QUOTES
  ? { error: `That is more than ${MAX_QUOTES} quotes. Paste part of the draft at a time` } : null);

/** Letters and digits only, with a way back to where each one came from.
 * Ignoring spaces and hyphens rides out line-break hyphens in scans. */
function squash(text) {
  let letters = '';
  const at = [];
  for (let i = 0; i < text.length; i += 1) {
    if (!isWordChar(text[i])) continue;
    for (const c of text[i].normalize('NFKD').toLowerCase()) {
      if (isWordChar(c)) { letters += c; at.push(i); }
    }
  }
  return { letters, at, text };
}
const squashCase = lastResult(squash);

/** Not part of a longer word: "constitutional" is not a quotation of
 * "unconstitutional", nor of "non-constitutional" or "un-\nconstitutional". */
function onWordEdges({ at, text }, from, to) {
  return !/[\p{L}\p{N}](?:[-‐‑\u00ad]\s*)?$/u.test(text.slice(Math.max(0, at[from] - 4), at[from]))
    && !/^(?:[-‐‑\u00ad]\s*)?[\p{L}\p{N}]/u.test(text.slice(at[to - 1] + 1, at[to - 1] + 5));
}

/** The pieces of a quotation between its ellipses and [altered] words. */
export function quotePieces(quote) {
  return quote
    .replace(/\[(\p{L})\](?=\p{L})/gu, '$1')
    .split(/\[[^\]]*\]|(?:\.\s*){3,}|…|(?:\*\s*){3}/u)
    .map((p) => squash(p).letters)
    .filter(Boolean);
}

const MAX_GAP = 600;

/** Every place a piece stands as whole words. Kept with the text, so a paste
 * full of repeated pieces is one search each. */
function places(hay, piece) {
  hay.found ??= new Map();
  if (!hay.found.has(piece)) {
    const starts = [];
    for (let p = hay.letters.indexOf(piece); p !== -1; p = hay.letters.indexOf(piece, p + 1)) {
      if (onWordEdges(hay, p, p + piece.length)) starts.push(p);
    }
    hay.found.set(piece, starts);
  }
  return hay.found.get(piece);
}

/** Finds the quotation in `text`; returns the span in the original, or null.
 * One pass per piece, keeping only the nearest place the piece before it could
 * end: trying every combination would let one paste stall the server. */
export function locateQuote(quote, text) {
  const pieces = quotePieces(quote);
  if (pieces.length === 0) return null;
  const hay = squashCase(text);
  let reach = places(hay, pieces[0]).map((p) => ({ start: p, end: p + pieces[0].length }));
  for (const piece of pieces.slice(1)) {
    const next = [];
    let k = -1;
    for (const p of places(hay, piece)) {
      while (k + 1 < reach.length && reach[k + 1].end <= p) k += 1;
      if (k >= 0 && p - reach[k].end <= MAX_GAP) next.push({ start: reach[k].start, end: p + piece.length });
    }
    if (next.length === 0) return null;
    reach = next;
  }
  if (reach.length === 0) return null;
  const { start, end } = reach[0];
  return { start: hay.at[start], end: hay.at[end - 1] + 1, altered: pieces.length > 1 || /\[/.test(quote) };
}

/** The passage sharing most words with the quotation, for showing what the
 * opinion really says. */
const splitWords = (s) => [...s.matchAll(/[\p{L}\p{N}]+/gu)].map((w) => ({ w: w[0].toLowerCase(), i: w.index, end: w.index + w[0].length }));
const wordsOf = lastResult(splitWords);

export function closestPassage(quote, text) {
  const want = splitWords(quote);
  const hay = wordsOf(text);
  const n = Math.min(want.length, hay.length);
  if (n < 4) return null;
  const need = new Map();
  for (const { w } of want) need.set(w, (need.get(w) || 0) + 1);
  const have = new Map();
  let hits = 0;
  let best = { score: 0, at: 0 };
  const add = (w) => {
    have.set(w, (have.get(w) || 0) + 1);
    if (have.get(w) <= (need.get(w) || 0)) hits += 1;
  };
  const drop = (w) => {
    if (have.get(w) <= (need.get(w) || 0)) hits -= 1;
    have.set(w, have.get(w) - 1);
  };
  for (let i = 0; i < hay.length; i += 1) {
    add(hay[i].w);
    if (i >= n) drop(hay[i - n].w);
    if (i >= n - 1 && hits > best.score) best = { score: hits, at: i - n + 1 };
  }
  return { score: best.score / want.length, start: hay[best.at].i, end: hay[best.at + n - 1].end };
}

export function passage(text, { start, end }, around = 160) {
  let a = Math.max(0, start - around);
  let b = Math.min(text.length, end + around);
  while (a > 0 && /\S/.test(text[a - 1])) a -= 1;
  while (b < text.length && /\S/.test(text[b])) b += 1;
  const tidy = (s) => s.replace(/\s+/g, ' ');
  return { before: tidy((a > 0 ? '… ' : '') + text.slice(a, start)), words: tidy(text.slice(start, end)), after: tidy(text.slice(end, b) + (b < text.length ? ' …' : '')) };
}

const isSeparate = (type) => /dissent|concur/i.test(type || '');
const voice = (type) => (/dissent/i.test(type) ? 'a dissent' : 'a concurrence');

export function checkQuote(quote, opinionCase, separateOpinion) {
  const { opinions = [], head_matter: summary = '' } = opinionCase.casebody || {};
  const main = opinions.filter((o) => !isSeparate(o.type));
  const separate = opinions.filter((o) => isSeparate(o.type));
  const lookIn = (list) => {
    for (const o of list) {
      const span = locateQuote(quote, o.text);
      if (span) return { o, span };
    }
    return null;
  };

  const byline = (o) => {
    const who = (o.author || '').replace(/[\s,.;:]+$/, '').replace(/^Me\. /, 'Mr. '); // a common scanning slip
    return `${voice(o.type)}${who ? ` by ${who}` : ''}`;
  };
  const inMain = lookIn(main);
  const negated = inMain && /\b(not|no|never|cannot|nor|without|neither)\s+$/i.exec(inMain.o.text.slice(Math.max(0, inMain.span.start - 12), inMain.span.start));
  if (negated) return { quote, status: 'declined', note: `The opinion says “${negated[1]}” right before these words.`, passage: passage(inMain.o.text, inMain.span) };
  if (inMain) return { quote, status: 'ok', note: inMain.span.altered ? 'Found, with the changes marked in your quote.' : 'Found in the court’s opinion, word for word.', passage: passage(inMain.o.text, inMain.span) };
  const inSeparate = lookIn(separate);
  if (inSeparate) {
    return {
      quote,
      status: separateOpinion ? 'ok' : 'broken',
      note: separateOpinion
        ? `Found in ${byline(inSeparate.o)}, as you say.`
        : `These words are from ${byline(inSeparate.o)}. The court did not say them.`,
      passage: passage(inSeparate.o.text, inSeparate.span),
    };
  }
  const inSummary = locateQuote(quote, summary);
  if (inSummary) return { quote, status: 'declined', note: 'These words are from the summary printed above the opinion, not the opinion itself.', passage: passage(summary, inSummary) };
  if (opinions.length === 0) return { quote, status: 'declined', note: 'The archive has no opinion text for this case.' };

  const near = opinions.map((o) => ({ o, c: closestPassage(quote, o.text) })).filter((x) => x.c).sort((x, y) => y.c.score - x.c.score)[0];
  if (near && near.c.score >= 0.6) {
    // Could be a scanning error in the archive, so this isn't called false.
    return { quote, status: 'declined', note: 'The wording does not match. This is the closest passage in the opinion.', passage: passage(near.o.text, near.c, 60) };
  }
  if (quotePieces(quote).join('').length < 12) return { quote, status: 'declined', note: 'These words are not in the opinion. They are too few to call it a misquote.' };
  return { quote, status: 'broken', note: 'These words are not in the opinion.' };
}

// ---- the verdict -----------------------------------------------------

export async function checkCitation(cite, archive, overruled = OVERRULED) {
  const checks = [];
  const label = `${cite.volume} ${cite.reporter} ${cite.page}`;
  const result = (verdict, headline, extra = {}) => ({ verdict, headline, citation: label, name: cite.name, year: cite.year, checks, quotes: [], ...extra });
  const fail = (text) => checks.push({ ok: false, text });
  const pass = (text) => checks.push({ ok: true, text });

  if (cite.slugs.length !== 1) return result('declined', `Our archive does not cover ${cite.reporter}`);
  const [slug] = cite.slugs;
  const volume = await archive.volume(slug, cite.volume);
  if (!volume) return result('declined', `Our archive does not have volume ${cite.volume} of ${cite.reporter}`);

  const page = Number(cite.page);
  const starting = volume.filter((c) => Number(c.first_page) === page);
  if (starting.length === 0) {
    const around = volume.find((c) => Number(c.first_page) < page && page <= Number(c.last_page));
    if (!around) {
      fail(`Nothing found at ${label}`);
      return result('declined', 'We could not find a case at that citation');
    }
    const actual = { name: around.name_abbreviation, url: archive.link(slug, cite.volume, around) };
    fail(`${label} is a page in the middle of ${around.name_abbreviation}`);
    if (cite.parties.length && partiesFound(cite.parties, around) === cite.parties.length) {
      return result('declined', `That case starts at page ${around.first_page}`, { actual });
    }
    return result('broken', 'There is no such case at that citation', { actual });
  }

  const ranked = starting.map((c) => ({ c, n: partiesFound(cite.parties, c) })).sort((a, b) => b.n - a.n);
  const { c: entry, n: matched } = ranked[0];
  const actual = { name: entry.name_abbreviation, url: archive.link(slug, cite.volume, entry), court: entry.court?.name, date: entry.decision_date };
  pass(`A case starts at ${label}`);

  if (cite.parties.length === 0) return result('declined', 'Add the case name and we can check it', { actual });
  if (matched === 0) {
    fail(`It is ${entry.name_abbreviation}, not ${cite.name}`);
    return result('broken', 'That citation belongs to a different case', { actual });
  }
  let verdict = 'backed';
  let headline = null;
  const doubt = (text) => { fail(text); if (verdict === 'backed') { verdict = 'declined'; headline = text; } };
  if (matched < cite.parties.length) doubt(`The archive calls this case ${entry.name_abbreviation}`);
  else pass(`It is ${entry.name_abbreviation}`);

  const decided = String(entry.decision_date || '').slice(0, 4);
  if (cite.year && cite.year !== decided) doubt(`It was decided in ${decided}, not ${cite.year}`);
  else if (cite.year) pass(`Decided in ${decided}`);
  if (cite.pin && (Number(cite.pin) < page || Number(cite.pin) > Number(entry.last_page))) doubt(`Page ${cite.pin} is outside the opinion (${entry.first_page}–${entry.last_page})`);

  const listed = (entry.citations || []).map((c) => reporterKey(c.cite));
  for (const other of cite.parallels) if (!listed.includes(reporterKey(other))) doubt(`The archive does not list ${other} for this case`);

  const usCites = [label, ...(entry.citations || []).map((c) => c.cite)].filter((c) => /^\d+ U\. ?S\. \d+$/.test(c));
  let gone = null;
  if (usCites.length && !overruled) doubt('We could not read our list of overruled cases');
  else if (usCites.length) {
    const listed = findOverruled(overruled, usCites);
    const isIt = listed && (starting.length === 1 || listed.names.some((n) => partiesFound(n.split(' v. '), entry) > 0));
    if (isIt) {
      gone = describeOverruled(listed);
      if (cite.saidOverruled) pass(`${gone.headline}. Your draft says it was overruled`);
      else fail(gone.headline);
      for (const note of gone.notes) fail(note);
      verdict = 'declined';
      headline = gone.headline;
    } else if (listed) doubt(`${listed.names[0]}, which starts on the same page, is listed as overruled. We cannot tell the two apart`);
    else pass('Not on our list of overruled cases. That does not prove it is still good law');
  }

  let quotes = [];
  if (cite.quotes.length) {
    const full = await archive.opinion(slug, cite.volume, entry);
    quotes = cite.quotes.map((q) => checkQuote(q, full, cite.separateOpinion));
    const worst = quotes.find((q) => q.status === 'broken') || quotes.find((q) => q.status === 'declined');
    if (worst?.status === 'broken') { verdict = 'broken'; headline = /did not say/.test(worst.note) ? 'Real case, but the court did not say this' : 'Real case, but the quote is not in it'; }
    else if (worst && verdict === 'backed') { verdict = 'declined'; headline = 'Real case, but check the quote'; }
  }
  return result(verdict, headline || (quotes.length ? 'Real case, real words' : 'This case is real'), { actual, quotes, overruled: Boolean(gone) });
}
