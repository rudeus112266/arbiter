import { BACKEND_URL } from './backendUrl.js';
import { $ } from './ui.js';

/** The page is written for "nothing stands behind the $50". Only a server that
 * says its cover is live changes that, and then only to "test money". */
export function showMoney(cover) {
  if (!cover?.live) return;
  const strong = document.createElement('strong');
  strong.textContent = 'This is test money.';
  $('money-note').replaceChildren(strong, ` The checks are real. If you take the cover, $${cover.amount} of test money is set aside for you. It has no real value.`);
  $('privacy-note').textContent = 'Your text is not stored. If you take cover on a citation, that citation and its quotes become public, and we show you exactly what first. Only volume and page numbers go to the case archive, Harvard’s Caselaw Access Project, which ends around 2019.';
}

fetch(`${BACKEND_URL}/covers`).then((res) => (res.ok ? res.json() : null)).then((body) => showMoney(body?.cover)).catch(() => {});
