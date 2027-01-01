import { BACKEND_URL } from './backendUrl.js';
import { errorFromResponse } from './errors.js';
import { $, setStatus, withBusy } from './ui.js';
import { showMoney } from './moneyNote.js';

// The third case is the best known of those ChatGPT invented in Mata v.
// Avianca (S.D.N.Y. 2023). The second quote is real, but from the dissent.
const EXAMPLE = `“Separate educational facilities are inherently unequal.” Brown v. Board of Education, 347 U.S. 483, 495 (1954).

As the Court held in Plessy v. Ferguson, 163 U.S. 537 (1896), “Our Constitution is color-blind, and neither knows nor tolerates classes among citizens.”

A bankruptcy stay also tolls the limitations period. Varghese v. China Southern Airlines Co., 925 F.3d 1339 (11th Cir. 2019).`;

const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

function verdictLine(claim, cover) {
  if (claim.verdict === 'backed') return el('p', 'verdict', el('strong', 'amount', `$${cover.amount}`), ' says this is right.');
  return el('p', 'verdict', claim.verdict === 'broken' ? 'Don’t file this.' : 'We won’t back this yet.');
}

function quoteBlock(q) {
  const block = el('div', 'quote', el('p', 'note', q.note));
  if (q.passage) {
    block.append(el('blockquote', '', q.passage.before, el('mark', '', q.passage.words), q.passage.after));
  } else {
    block.append(el('blockquote', '', el('s', '', q.quote)));
  }
  return block;
}

function card(claim, cover) {
  const node = el('article', `claim ${claim.verdict}`, verdictLine(claim, cover));
  if (claim.verdict === 'backed' && !cover.live) node.append(el('p', 'demo-note muted small', 'Demo: no real money is behind this yet.'));
  if (claim.verdict === 'backed' && cover.live) node.append(el('p', 'demo-note muted small', 'This is test money. It has no real value.'));
  node.append(el('h2', '', claim.name || claim.citation), el('p', 'cite muted small', claim.citation + (claim.year ? ` (${claim.year})` : '')), el('p', 'headline', claim.headline));
  node.append(...claim.quotes.map(quoteBlock));
  if (claim.checks.length) {
    node.append(el('ul', 'checks small', ...claim.checks.map((c) => el('li', c.ok ? 'ok' : 'no', el('span', 'visually-hidden', c.ok ? 'Passed: ' : 'Problem: '), c.text))));
  }
  if (claim.actual) {
    const link = el('a', 'source small', `Read ${claim.actual.name}`);
    link.href = claim.actual.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    node.append(link);
  }
  if (claim.offer) import('./coverPanel.js').then(({ coverPanel }) => node.append(coverPanel(claim, cover)));
  return node;
}

export function summary({ claims, skipped, unattributedQuotes }) {
  if (claims.length === 0) return 'We found no citations we can read. They look like this: Brown v. Board of Education, 347 U.S. 483 (1954).';
  const count = (v) => claims.filter((c) => c.verdict === v).length;
  const parts = [[count('backed'), 'backed'], [count('broken'), 'wrong'], [count('declined'), 'not backed']].filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
  let text = `${claims.length} citation${claims.length === 1 ? '' : 's'}: ${parts.join(', ')}.`;
  if (skipped) text += ` ${skipped} more not checked: paste a shorter passage.`;
  if (unattributedQuotes) text += ` ${unattributedQuotes} quote${unattributedQuotes === 1 ? '' : 's'} not checked: we could not tell which case ${unattributedQuotes === 1 ? 'it belongs' : 'they belong'} to.`;
  return text;
}

async function check() {
  const text = $('draft').value.trim();
  const status = $('status');
  if (!text) {
    setStatus(status, 'Paste some text first.', 'error');
    $('draft').focus();
    return;
  }
  $('results').replaceChildren();
  $('example').disabled = true;
  await withBusy($('go'), 'Checking…', status, async () => {
    setStatus(status, 'Opening the cases…');
    const res = await fetch(`${BACKEND_URL}/claims/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(60_000),
    }).catch(() => { throw new Error('we could not reach the server. Check your connection and try again'); });
    if (!res.ok) throw await errorFromResponse(res, 'the check failed. Please try again');
    const result = await res.json();
    showMoney(result.cover);
    setStatus(status, summary(result), result.claims.length ? 'info' : 'error');
    $('results').replaceChildren(...result.claims.map((c, i) => {
      const node = card(c, result.cover);
      node.style.setProperty('--i', i);
      return node;
    }));
    if (result.claims.length) status.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  $('example').disabled = false;
}

$('form').addEventListener('submit', (e) => { e.preventDefault(); check(); });
$('example').addEventListener('click', () => { $('draft').value = EXAMPLE; check(); });
