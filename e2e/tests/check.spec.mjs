import { test, expect } from './fixtures.mjs';

const cover = { amount: '50', currency: 'USD', days: 30, live: false };
const claim = (over) => ({ verdict: 'backed', headline: 'Real case, real words', citation: '1 U.S. 1', name: 'A v. B', year: '1800', checks: [{ ok: true, text: 'It is A v. B' }], quotes: [], ...over });
const answer = (page, body, status = 200) => page.route('**/claims/check', (r) => r.fulfill({ status, json: body }));

test.beforeEach(({ page }) => page.goto('/check.html'));

test('the example shows money behind the good citation and none behind the others', async ({ page }) => {
  let sent;
  await page.route('**/claims/check', (r) => {
    sent = r.request().postDataJSON().text;
    return r.fulfill({ json: { cover, skipped: 0, unattributedQuotes: 0, claims: [
      claim({ quotes: [{ quote: 'x', status: 'ok', note: 'Found.', passage: { before: 'so ', words: 'x', after: ' <img src=x onerror=alert(1)>' } }] }),
      claim({ verdict: 'broken', name: 'C v. D', headline: 'There is no such case at that citation' }),
      claim({ verdict: 'declined', name: 'E v. F', headline: 'Our archive does not cover F.4th' }),
    ] } });
  });
  await page.getByRole('button', { name: 'Show me an example' }).click();
  await expect(page.getByRole('status')).toHaveText('3 citations: 1 backed, 1 wrong, 1 not backed.');
  expect(sent).toContain('Varghese');
  const cards = page.getByRole('article');
  await expect(cards.nth(0)).toContainText('$50 says this is right.');
  await expect(cards.nth(1)).toContainText('Don’t file this.');
  await expect(cards.nth(2)).toContainText('We won’t back this yet.');
  await expect(page.getByText('$50 says')).toHaveCount(1);
  await expect(page.locator('#results img'), 'archive text is never markup').toHaveCount(0);
  await expect(cards.nth(0)).toContainText('no real money is behind this yet');
  await expect(cards.nth(1)).not.toContainText('real money');
  await expect(page.getByText('no money is set aside')).toBeVisible();

  // One column: heading, form, then each result, all the full width.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const boxes = await page.locator('main > header, main > form, article, main > footer').evaluateAll((els) => els.map((e) => ({ top: e.offsetTop, bottom: e.offsetTop + e.offsetHeight, width: e.offsetWidth })));
    expect(boxes).toHaveLength(6);
    boxes.slice(1).forEach((b, i) => expect(b.top, `block ${i + 1} at ${width}px`).toBeGreaterThanOrEqual(boxes[i].bottom));
    expect(new Set(boxes.map((b) => b.width)).size).toBe(1);
  }
});

test('nothing pasted, no citations, and a failing server each say what to do', async ({ page }) => {
  const go = page.getByRole('button', { name: 'Check it' });
  await go.click();
  await expect(page.getByRole('status')).toHaveText('Paste some text first.');

  await page.getByLabel('Your draft').fill('No law here.');
  await answer(page, { cover, claims: [], skipped: 0, unattributedQuotes: 0 });
  await go.click();
  await expect(page.getByRole('status')).toContainText('found no citations');

  await answer(page, { error: 'rate limit exceeded for claims, try again shortly' }, 429);
  await go.click();
  await expect(page.getByRole('status')).toContainText('try again');
  await expect(go).toBeEnabled();
});

test('an unreachable archive never puts money behind anything', async ({ page }) => {
  await page.getByLabel('Your draft').fill('Roe v. Wade, 410 U.S. 113 (1973).');
  await page.getByRole('button', { name: 'Check it' }).click();
  await expect(page.getByRole('article')).toContainText('We won’t back this yet.');
  await expect(page.getByText('$50 says')).toHaveCount(0);
});
