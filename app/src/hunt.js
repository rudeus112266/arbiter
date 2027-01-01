import { covers, session, claimBlock, day, el, moneyLink } from './coverSetup.js';
import { messageOf } from './errors.js';
import { $, sentence, setStatus, withBusy } from './ui.js';

let fields = 0;
function field(label, input) {
  input.id = `field-${fields += 1}`;
  const text = el('label', '', label);
  text.htmlFor = input.id;
  return [text, input];
}

function challengeForm(item, { cover, grounds }) {
  const ground = el('select', '', ...Object.entries(grounds)
    .filter(([key]) => (key !== 'not_in_opinion' || item.claim.quotes.length) && (key !== 'wrong_year' || item.claim.year))
    .map(([key, text]) => new Option(text, key)));
  const explanation = el('textarea');
  explanation.rows = 4;
  explanation.maxLength = 1000;
  const link = el('input');
  link.type = 'url';
  link.placeholder = 'https://';
  const send = el('button', '', `Put down $${cover.bond} and challenge`);
  const status = el('p', 'status');
  status.setAttribute('role', 'status');
  const form = el('form', 'stack',
    ...field('What is wrong?', ground),
    ...field('Where should we look, and what is there?', explanation),
    ...field('Link to the judgment (optional)', link),
    el('p', 'muted small', `You put down $${cover.bond} of test money. If you are right you get it back plus $${cover.reward}. If not, you lose it. A person on our team decides. If nobody has after ${cover.judgeDays} days, you get your $${cover.bond} back. We lose money when you are right, so hold us to it.`),
    el('p', 'muted small', 'Only our team reads what you write here. A public test record keeps your account number and the amounts for good.'),
    el('div', 'actions', send), status);
  form.noValidate = true;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    withBusy(send, 'One moment…', status, async () => {
      if (explanation.value.trim().length < 20) throw new Error('say where to look and what is there, in at least 20 characters');
      await covers.challenge(item.id, { ground: ground.value, explanation: explanation.value, link: link.value.trim() }, cover, (text) => setStatus(status, text));
      // Said first: the money has moved, whatever happens to the page next.
      setStatus($('status'), 'Your challenge is in. You will find the decision under “Yours”.', 'ok');
      form.closest('details').remove();
      $('status').scrollIntoView({ block: 'center' });
      await refresh().catch(() => setStatus($('status'), 'Your challenge is in. We could not update this page, so reload it to see your challenge under “Yours”.', 'ok'));
    });
  });
  return el('details', 'cover-panel', el('summary', '', 'This is wrong'), form);
}

function openCard(item, page) {
  const state = item.status === 'challenged'
    ? el('p', 'muted small', 'Someone is challenging this now. If they turn out to be wrong, you can try.')
    : el('p', 'muted small', `Open until ${day(item.expiresAt)}`);
  const node = el('article', 'claim', claimBlock(item.claim), state);
  if (item.status === 'active') node.append(challengeForm(item, page));
  return node;
}

const COVER_STATE = {
  active: (c) => `Covered until ${day(c.expiresAt)}.`,
  challenged: () => 'Someone is challenging this. We are looking into it.',
  upheld: (c, { amount }, owed) => `It was wrong. $${amount} of test money ${owed ? 'is yours' : 'was paid to your account'}.`,
  expired: () => 'The cover has ended. Nobody showed it was wrong.',
};
const HUNT_STATE = {
  open: () => 'We are looking into your challenge.',
  upheld: (c, { reward, bond }, owed) => `You were right. $${Number(reward) + Number(bond)} of test money ${owed ? 'is yours' : 'was paid to your account'}.`,
  rejected: (c, { bond }) => `We did not agree, so you lost your $${bond}.`,
  unjudged: (c, { bond }) => `Nobody decided in time. You got your $${bond} back.`,
  closed: () => 'This challenge is closed.',
};
const mineCard = (kind, text, item) => el('article', 'claim', el('p', 'muted small', kind), claimBlock(item.claim), el('p', 'headline', text));

function showMine(mine, cover) {
  const cards = [
    ...mine.covers.map((c) => mineCard('Your cover', COVER_STATE[c.status](c, cover, mine.owed), c)),
    ...mine.hunts.map((h) => mineCard('Your challenge', (HUNT_STATE[h.result] ?? HUNT_STATE.closed)(h, cover, mine.owed), h)),
  ];
  $('yours').replaceChildren(...(cards.length ? [el('h2', '', 'Yours'), ...(mine.owed ? [el('p', '', `$${mine.owed} of test money is waiting for you. Your account could not receive it. It is safe: once your account accepts this money again, open this page and we will send it.`)] : []), ...cards] : []));
}

async function refresh() {
  const page = await covers.list();
  const { cover } = page;
  if (!cover.live) {
    $('open').replaceChildren();
    $('lede').textContent = 'There is nothing to hunt here yet: no money stands behind our citations on this server.';
    return;
  }
  $('lede').textContent = `Know your cases? We put $${cover.amount} of test money behind each of these. Show that one is wrong and we pay you $${cover.reward}.`;
  $('money').replaceChildren(...(cover.contract ? [moneyLink(cover)] : []));
  $('open').replaceChildren(...(page.covers.length ? page.covers.map((c) => openCard(c, page)) : [el('p', '', 'No citations are covered right now. Come back soon.')]));
  if (!session.getAddress() && !(await session.restore())) return;
  const load = async (options) => {
    const mine = await covers.mine(options);
    if (mine) return showMine(mine, cover);
    const button = el('button', 'secondary', 'Show yours');
    button.type = 'button';
    button.addEventListener('click', () => withBusy(button, 'One moment…', $('status'), () => load()));
    return $('yours').replaceChildren(button);
  };
  await load({ silent: true });
}

refresh().catch((err) => setStatus($('status'), sentence(messageOf(err)), 'error'));
