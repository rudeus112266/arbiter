import { test, expect } from './fixtures.mjs';

const live = { amount: '50', currency: 'USD', days: 30, live: true, testMoney: true, fee: '1', reward: '10', bond: '2', judgeDays: 7, contract: 'CTEST' };
const claim = { citation: '1 U.S. 1', name: 'A v. B', year: '1800', quotes: ['so be it <img src=x>'] };
const ukClaim = { citation: '[2016] UKSC 60', name: 'A v B', quotes: [], source: 'https://example.test/case' };
const checked = { verdict: 'backed', headline: 'Real case, real words', ...claim, quotes: [], checks: [], offer: { claim, token: 'sealed' } };
const grounds = { no_case: 'No case starts there', not_in_opinion: 'The quoted words are not in the court’s opinion' };
const soon = Math.floor(Date.now() / 1000) + 30 * 86_400;
const item = { id: '7', claim, fingerprint: 'ab', status: 'active', expiresAt: soon };

// The app reads balances from the public Horizon, which this server's CSP
// (pointed at an unreachable one) does not allow; fixtures.mjs answers it.
test.use({ bypassCSP: true });

/** The server's side of the money, answered here; sign-in and pages are real. */
async function server(page, { covers = [item], pay = { ...item }, mine = { covers: [], hunts: [] } } = {}) {
  const sent = [];
  const on = (path, json, status = 200) => page.route(`**${path}`, (r) => {
    if (r.request().method() === 'POST') sent.push([path, r.request().postDataJSON()]);
    return r.fulfill({ status, json: typeof json === 'function' ? json(r) : json });
  });
  await page.route('**/config', async (r) => r.fulfill({ json: { ...(await (await r.fetch()).json()), usdc: { code: 'USDC' } } }));
  // A real, signable transaction: the login challenge for any account.
  const xdr = (await (await page.request.post('/workers/GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5/session/challenge')).json()).xdr;
  await on('/covers', (r) => (r.request().method() === 'POST' ? { ...item, status: 'unpaid', xdr } : { cover: live, grounds, covers }));
  await on('/covers/7/pay', pay);
  await on('/covers/mine', () => mine);
  await on('/covers/7/challenge', { evidence: 'e'.repeat(64), xdr });
  await on(`/covers/7/challenge/${'e'.repeat(64)}/pay`, { result: 'open' });
  await on('/uk/check', { cover: live, checkedAt: '2026-12-31T10:00:00Z', skipped: 0, unattributedQuotes: 0, cases: [{ citation: '[2016] UKSC 60', also: [], name: 'A v B', status: 'match', headline: 'This case exists', source: null, quotes: [], offer: { claim: ukClaim, token: 'sealed-uk' } }, { citation: '[2016] UKSC 61', also: [], name: 'C v D', status: 'unknown', headline: 'x', source: null, quotes: [] }] });
  await on('/claims/check', { cover: live, claims: [checked], skipped: 0, unattributedQuotes: 0 });
  return sent;
}

test('a buyer sees exactly what becomes public and agrees before paying test money', async ({ page }) => {
  const sent = await server(page);
  await page.goto('/check.html');
  await expect(page.getByText('This is test money.').first()).toBeVisible();
  await expect(page.getByText('nothing is paid out')).toHaveCount(0);
  await page.getByLabel('Your draft').fill('My secret plan. A v. B, 1 U.S. 1 (1800).');
  await page.getByRole('button', { name: 'Check it' }).click();
  await page.getByText('Take the $50 cover for $1').click();
  const card = page.getByRole('article');
  await expect(card).toContainText('Anyone will be able to read this');
  await expect(card.locator('.public-claim')).toHaveText('A v. B1 U.S. 1 (1800)“so be it <img src=x>”');
  await expect(card).toContainText('still good law');
  const pay = page.getByRole('button', { name: 'Pay $1 of test money' });
  await expect(pay).toBeDisabled();
  await page.getByLabel('I agree that this text becomes public').check();
  await pay.click();
  await expect(card).toContainText('Covered until');
  expect(sent.map(([path]) => path)).toEqual(['/claims/check', '/covers', '/covers/7/pay']);
  expect(sent[1][1]).toMatchObject({ offer: 'sealed', agreed: true });
  expect(JSON.stringify(sent.slice(1))).not.toContain('secret plan');
});

test('a real UK case can be backed with test money, and nothing else can', async ({ page }) => {
  const sent = await server(page);
  await page.goto('/uk.html');
  await expect(page.getByRole('link', { name: /Prove it and get paid/ })).toBeVisible();
  await page.getByRole('button', { name: 'Show me an example' }).click();
  await expect(page.getByText('Take the $50 cover for $1')).toHaveCount(1);
  await page.getByText('Take the $50 cover for $1').click();
  const card = page.getByRole('article').first();
  await expect(card.locator('.public-claim')).toHaveText('A v B[2016] UKSC 60Open the case');
  await expect(card.getByRole('link', { name: /See the money/ })).toHaveAttribute('href', /stellar\.expert\/explorer\/testnet\/contract\/CTEST/);
  await page.getByLabel('I agree that this text becomes public').check();
  await page.getByRole('button', { name: 'Pay $1 of test money' }).click();
  await expect(card).toContainText('Covered until');
  expect(sent.find(([p]) => p === '/covers')[1]).toMatchObject({ offer: 'sealed-uk', agreed: true });
});

test('a hunter challenges, and is told the cost and who decides', async ({ page }) => {
  const mine = { covers: [], hunts: [] };
  const sent = await server(page, { mine });
  await page.goto('/hunt.html');
  await expect(page.locator('main')).toContainText('we pay you $10');
  await page.getByText('This is wrong', { exact: true }).click();
  const form = page.locator('form');
  await expect(form).toContainText('If not, you lose it. A person on our team decides.');
  await form.getByLabel('What is wrong?').selectOption('not_in_opinion');
  const send = form.getByRole('button', { name: 'Put down $2 and challenge' });
  await send.click();
  await expect(form.getByRole('status')).toContainText('at least 20 characters');
  await form.getByLabel('Where should we look').fill('Page 1 says “so it was”, not this.');
  mine.hunts.push({ ...item, status: 'challenged', ground: grounds.not_in_opinion, result: 'open' });
  await send.click();
  await expect(page.locator('#status')).toContainText('Your challenge is in');
  await expect(page.locator('#yours')).toContainText('We are looking into your challenge.');
  expect(sent.find(([p]) => p === '/covers/7/challenge')[1]).toMatchObject({ ground: 'not_in_opinion' });
});

test('a challenge that went through says so even if the page cannot update', async ({ page }) => {
  await server(page);
  await page.goto('/hunt.html');
  await page.getByText('This is wrong', { exact: true }).click();
  const form = page.locator('form');
  await form.getByLabel('Where should we look').fill('Page 1 says “so it was”, not this.');
  await page.route('**/covers', (r) => r.abort());
  await form.getByRole('button', { name: 'Put down $2 and challenge' }).click();
  await expect(page.locator('#status')).toContainText('Your challenge is in. We could not update this page');
  await expect(form).toHaveCount(0);
});

test('agreement cannot be withdrawn halfway and then ignored', async ({ page }) => {
  await server(page);
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/covers', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    await held;
    return r.fulfill({ status: 409, json: { error: 'not now' } });
  });
  await page.goto('/uk.html');
  await page.getByRole('button', { name: 'Show me an example' }).click();
  await page.getByText('Take the $50 cover for $1').click();
  const agree = page.getByLabel('I agree that this text becomes public');
  const pay = page.getByRole('button', { name: 'Pay $1 of test money' });
  await agree.check();
  await pay.click();
  await expect(agree).toBeDisabled();
  release();
  await expect(page.getByRole('article').first()).toContainText('Not now');
  await agree.uncheck();
  await expect(pay).toBeDisabled();
});

test('money that could not be delivered is shown as waiting, not as paid', async ({ page }) => {
  await server(page, { mine: { covers: [{ ...item, status: 'upheld' }], hunts: [], owed: '50' } });
  // Someone already signed in: challenge once, which also loads "Yours".
  await page.goto('/hunt.html');
  await page.getByText('This is wrong', { exact: true }).click();
  await page.locator('form').getByLabel('Where should we look').fill('Page 1 says “so it was”, not this.');
  await page.getByRole('button', { name: 'Put down $2 and challenge' }).click();
  await expect(page.locator('#yours')).toContainText('$50 of test money is waiting for you');
  await expect(page.locator('#yours')).not.toContainText('was paid to your account');
});

test('with no payout switched on, the hunters’ page says so', async ({ page }) => {
  await page.goto('/hunt.html');
  await expect(page.locator('#lede')).toContainText('no money stands behind our citations');
  await expect(page.getByRole('article')).toHaveCount(0);
});

for (const path of ['/check.html', '/hunt.html']) {
  test(`${path} fits a phone and uses no crypto words`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await server(page, { mine: { covers: [{ ...item, status: 'upheld' }], hunts: [] } });
    await page.goto(path);
    if (path === '/check.html') {
      await page.getByLabel('Your draft').fill('x');
      await page.getByRole('button', { name: 'Check it' }).click();
    }
    await page.getByRole('article').first().locator('summary').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.locator('main')).not.toContainText(/wallet|crypto|blockchain|usdc|token|escrow|on-chain/i);
  });
}
