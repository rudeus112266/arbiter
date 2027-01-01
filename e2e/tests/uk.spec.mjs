import { test, expect } from './fixtures.mjs';

const item = (over) => ({ citation: '[2016] UKSC 60', also: [], name: 'A v B', status: 'match', headline: 'This case exists', source: { name: 'A v B', url: 'https://example.test/' }, quotes: [], ...over });

test('the example: a clear answer for each case, a dated record, and no claim about support', async ({ page }) => {
  await page.goto('/uk.html');
  let sent;
  await page.route('**/uk/check', (r) => {
    sent = r.request().postDataJSON().text;
    return r.fulfill({ json: { checkedAt: '2026-12-30T10:00:00Z', skipped: 0, unattributedQuotes: 1, cases: [
      item({ quotes: [{ quote: 'x', status: 'match', para: '46', note: 'In the judgment, word for word', passage: { before: 'a ', words: 'x', after: ' <img src=x>' } }], also: ['[2016] 1 WLR 4799'] }),
      item({ status: 'mismatch', headline: 'This citation belongs to a different case: C v D' }),
      item({ status: 'unknown', headline: 'Not found in the public archive', source: null }),
    ] } });
  });
  await expect(page.getByRole('button', { name: 'Print or save this record' })).toBeHidden();
  await page.getByRole('button', { name: 'Show me an example' }).click();
  await expect(page.getByRole('status')).toContainText('3 cases: 1 real, 1 not to use, 1 not confirmed. Checked 30 December 2026');
  await expect(page.getByRole('status')).toContainText('1 quote not checked');
  expect(sent).toContain('El Gendi');
  const cards = page.getByRole('article');
  await expect(cards.nth(0)).toContainText('paragraph 46');
  await expect(cards.nth(0)).toContainText('Not checked: [2016] 1 WLR 4799');
  await expect(cards.nth(1)).toContainText('Do not use this');
  await expect(cards.nth(2)).toContainText('If you cannot find it and read it, leave it out');
  await expect(cards.nth(0)).toContainText('Only you can decide whether it supports your argument');
  await expect(page.getByText('Only you can decide')).toHaveCount(1);
  await expect(page.locator('#results img')).toHaveCount(0);
  await expect(page.getByText('$50')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Print or save this record' })).toBeVisible();
});

test('a real case with a wrong quote is not something to throw away', async ({ page }) => {
  await page.goto('/uk.html');
  await page.route('**/uk/check', (r) => r.fulfill({ json: { checkedAt: '2026-12-30T10:00:00Z', skipped: 0, unattributedQuotes: 0, cases: [item({ status: 'mismatch', wrongQuote: true, headline: 'The case is real, but a quote is not in it' })] } }));
  await page.getByRole('button', { name: 'Show me an example' }).click();
  await expect(page.getByRole('status')).toContainText('1 case: 1 with a wrong quote.');
  await expect(page.getByRole('article')).toContainText('The quote is wrong');
  await expect(page.getByRole('article')).toContainText('Take out the words that are not in it');
  await expect(page.getByText('Do not use this')).toHaveCount(0);
});

test('when the archives are down, nothing is confirmed or accused', async ({ page }) => {
  await page.goto('/uk.html');
  await page.getByRole('button', { name: 'Check it' }).click();
  await expect(page.getByRole('status')).toHaveText('Paste what the AI wrote first.');
  await page.getByLabel('What the AI wrote').fill('Hesham Ali v SSHD [2016] UKSC 60');
  await page.getByRole('button', { name: 'Check it' }).click();
  await expect(page.getByRole('article')).toContainText('did not answer');
  await expect(page.getByText('This is real', { exact: true })).toHaveCount(0);
});
