import { covers, claimBlock, day, el, moneyLink } from './coverSetup.js';
import { setStatus, withBusy } from './ui.js';

/** Under a citation we backed: take the cover, after seeing what it covers
 * and exactly what becomes public. */
export function coverPanel({ offer }, cover) {
  const agree = el('input');
  agree.type = 'checkbox';
  const pay = el('button', '', `Pay $${cover.fee} of test money`);
  pay.type = 'button';
  pay.disabled = true;
  agree.addEventListener('change', () => { pay.disabled = !agree.checked; });
  const status = el('p', 'status');
  status.setAttribute('role', 'status');

  const panel = el('details', 'cover-panel',
    el('summary', '', `Take the $${cover.amount} cover for $${cover.fee}`),
    el('p', '', `You get $${cover.amount} of test money if someone shows, within ${cover.days} days, that this case is not at that citation, has another name${offer.claim.year ? ' or year' : ''}, or that the judgment does not contain these words.`),
    el('p', 'muted small', 'Not covered: what the case means, whether it supports your argument, or whether it is still good law. A person on our team decides each challenge.'),
    el('h3', '', 'Anyone will be able to read this'),
    claimBlock(offer.claim),
    el('p', 'muted small', 'People need to see it to check it. It is on our public list until the cover ends. We never show your name, your account or the rest of your draft.'),
    el('p', 'muted small', 'A public test record also keeps your account number, the amounts and a fingerprint of this text for good. Someone who already has the text could match it to that account number.'),
    cover.contract ? moneyLink(cover) : '',
    el('label', 'check', agree, ' I agree that this text becomes public'),
    el('div', 'actions', pay),
    el('p', 'muted small', 'Your account and any payout live in this browser. If you clear its data, they are gone.'),
    status);

  pay.addEventListener('click', async () => {
    if (!agree.checked) return;
    agree.disabled = true; // what was agreed to is what gets sent
    await withBusy(pay, 'One moment…', status, buy);
    agree.disabled = false;
  });
  async function buy() {
    const bought = await covers.takeCover(offer, cover, (text) => setStatus(status, text));
    const link = el('a', '', 'See it on the hunters’ page');
    link.href = '/hunt.html';
    const done = el('p', 'covered', el('strong', '', `Covered until ${day(bought.expiresAt)}.`), ` $${cover.amount} of test money is set aside for you. `, link);
    done.tabIndex = -1;
    panel.replaceWith(done);
    done.focus();
  }
  return panel;
}
