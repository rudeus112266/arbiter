import { BACKEND_URL } from './backendUrl.js';
import { errorFromResponse } from './errors.js';
import { $, setStatus, show, withBusy } from './ui.js';

// The first is a real false citation, from Ayinde v Haringey [2025] EWHC 1383 (Admin).
const EXAMPLE = `In R (on the application of El Gendi) v Camden LBC [2020] EWHC 2435 (Admin), the High Court emphasised the duty to provide interim accommodation.

“This appeal raises two issues relating to the deportation of ‘foreign criminals’”: Hesham Ali v SSHD [2016] UKSC 60 at [1].

See also Huang v SSHD [2007] UKHL 11.`;

const LABEL = { match: 'This is real', mismatch: 'Do not use this', unknown: 'We could not confirm this' };
const NEXT = {
  match: 'Read it before you use it. Only you can decide whether it supports your argument.',
  mismatch: 'Take it out, unless you find the right case yourself and read it.',
  unknown: 'Look for it yourself. If you cannot find it and read it, leave it out.',
};
// The case itself is fine here: never tell someone to drop a real authority.
const WRONG_QUOTE = ['The quote is wrong', 'The case is real. Take out the words that are not in it, or copy the right ones from the judgment.'];
const LOOK = { match: 'backed', mismatch: 'broken', unknown: 'declined' };

const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

function quoteBlock(q) {
  const block = el('div', 'quote', el('p', 'note', q.note + (q.para ? `, paragraph ${q.para}` : '') + '.'));
  block.append(q.passage
    ? el('blockquote', '', q.passage.before, el('mark', '', q.passage.words), q.passage.after)
    : el('blockquote', '', q.quote));
  return block;
}

function card(c, cover) {
  const node = el('article', `claim ${LOOK[c.status]}`, el('p', 'verdict', c.wrongQuote ? WRONG_QUOTE[0] : LABEL[c.status]), el('h2', '', c.name || c.citation));
  node.append(el('p', 'cite muted small', [c.citation, ...c.also].join(', ')), el('p', 'headline', `${c.headline}.`), ...c.quotes.map(quoteBlock));
  if (c.also.length) node.append(el('p', 'note small muted', `Not checked: ${c.also.join(', ')}.`));
  if (c.source) {
    const link = el('a', 'source small', `Read ${c.source.name}`);
    link.href = c.source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    node.append(link);
  }
  node.append(el('p', 'yours', c.wrongQuote ? WRONG_QUOTE[1] : NEXT[c.status]));
  if (c.offer && cover?.live) import('./coverPanel.js').then(({ coverPanel }) => node.append(coverPanel(c, cover)));
  return node;
}

export function summary({ cases, skipped, unattributedQuotes, checkedAt }) {
  if (cases.length === 0) return 'We found no UK cases in that. They look like this: Hesham Ali v SSHD [2016] UKSC 60.';
  const count = (s) => cases.filter((c) => c.status === s && !c.wrongQuote).length;
  const parts = [[count('match'), 'real'], [cases.filter((c) => c.wrongQuote).length, 'with a wrong quote'], [count('mismatch'), 'not to use'], [count('unknown'), 'not confirmed']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
  let text = `${cases.length} case${cases.length === 1 ? '' : 's'}: ${parts.join(', ')}. Checked ${new Date(checkedAt).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}.`;
  if (skipped) text += ` ${skipped} more not checked: paste them separately.`;
  if (unattributedQuotes) text += ` ${unattributedQuotes} quote${unattributedQuotes === 1 ? '' : 's'} not checked: we could not tell which case ${unattributedQuotes === 1 ? 'it belongs' : 'they belong'} to.`;
  return text;
}

async function check() {
  const text = $('draft').value.trim();
  const status = $('status');
  if (!text) {
    setStatus(status, 'Paste what the AI wrote first.', 'error');
    $('draft').focus();
    return;
  }
  $('results').replaceChildren();
  show($('record'), false);
  $('example').disabled = true;
  await withBusy($('go'), 'Checking…', status, async () => {
    setStatus(status, 'Opening the cases…');
    const res = await fetch(`${BACKEND_URL}/uk/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(90_000),
    }).catch(() => { throw new Error('we could not reach the server. Check your connection and try again'); });
    if (!res.ok) throw await errorFromResponse(res, 'the check failed. Please try again');
    const result = await res.json();
    setStatus(status, summary(result), result.cases.length ? 'info' : 'error');
    $('results').replaceChildren(...result.cases.map((c, i) => {
      const node = card(c, result.cover);
      node.style.setProperty('--i', i);
      return node;
    }));
    show($('record'), result.cases.length > 0);
    if (result.cases.length) status.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  $('example').disabled = false;
}

$('form').addEventListener('submit', (e) => { e.preventDefault(); check(); });
$('example').addEventListener('click', () => { $('draft').value = EXAMPLE; check(); });
$('print').addEventListener('click', () => window.print());

fetch(`${BACKEND_URL}/covers`).then((res) => (res.ok ? res.json() : null)).then((body) => {
  if (!body?.cover?.live) return;
  show($('hunt'), true);
  $('privacy').textContent = 'Your text is not stored. Only the citation goes to those sites. If you put test money behind a case, that case and its quotes become public, and we show you exactly what first.';
}).catch(() => {});
