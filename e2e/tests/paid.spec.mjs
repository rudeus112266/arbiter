import { test, expect } from './fixtures.mjs';

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const paid = (page) => page.locator('#panel-paid');

// The app reads balances from the public Horizon, which this server's CSP
// (pointed at an unreachable one) does not allow.
test.use({ bypassCSP: true });

async function openPaidForm(page, { online, quote }) {
  await page.route('**/config', async (r) => {
    const config = await (await r.fetch()).json();
    // No issuer: the stubbed balance does not name one either.
    await r.fulfill(json({ ...config, contractId: CONTRACT, instantAvailable: true, usdc: { code: 'USDC' } }));
  });
  await page.route('**/stats', (r) => r.fulfill(json({ onlineWorkers: online, totalResolved: 0, totalRefunded: 0 })));
  await page.route('**/oracle', (r) => r.fulfill(quote(r.request().postDataJSON().tier)));
  await page.goto('/dashboard.html');
  await page.getByRole('button', { name: 'Start in this browser' }).click();
  await paid(page).getByLabel('Your question').fill('Is it true?');
  await expect(paid(page).locator('option')).toHaveCount(4);
}
const priced = (tier) => json({ questionId: '7', amountStroops: '500000', amount: '0.0500000', tier, contractId: CONTRACT, surgeMultiplier: 1 }, 402);

test('the refund promise matches who answers', async ({ page }) => {
  await openPaidForm(page, { online: 0, quote: priced });
  await expect(paid(page)).toContainText('Nobody is online');
  await paid(page).getByLabel('Who should answer').selectOption('instant');
  await expect(paid(page)).not.toContainText('online to answer');
  await paid(page).getByRole('button', { name: 'See the price' }).click();
  await expect(paid(page)).toContainText('no person checks it');
  await expect(paid(page)).not.toContainText('if people do not agree');

  await paid(page).getByRole('button', { name: 'Cancel' }).click();
  await paid(page).getByLabel('Who should answer').selectOption('standard');
  await paid(page).getByRole('button', { name: 'See the price' }).click();
  await expect(paid(page)).toContainText('full refund if people do not agree');
});

test('too few people online for the chosen tier is said before paying', async ({ page }) => {
  await openPaidForm(page, { online: 2, quote: priced });
  await expect(paid(page)).toContainText('2 people are online to answer.');
  await paid(page).getByLabel('Who should answer').selectOption('priority');
  await expect(paid(page)).toContainText('Only 2 people are online');
  await expect(paid(page)).toContainText('most likely be refunded');
});

test('a refused price is shown as an error', async ({ page }) => {
  await openPaidForm(page, { online: 3, quote: () => json({ error: 'payments are not set up on this server' }, 503) });
  await paid(page).getByRole('button', { name: 'See the price' }).click();
  const status = paid(page).getByText('Payments are not set up on this server.');
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute('data-kind', 'error');
});
