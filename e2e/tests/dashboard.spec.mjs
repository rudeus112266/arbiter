import { test, expect } from './fixtures.mjs';

test('a visitor with no wallet gets a sandbox answer', async ({ page }) => {
  await page.goto('/dashboard.html');
  await page.getByLabel('Your question').first().fill('What year did Stellar launch?');
  await page.getByRole('button', { name: 'Ask', exact: true }).first().click();
  await expect(page.getByText(/What year did Stellar launch\?"/)).toBeVisible();
  await expect(page.getByRole('status').first()).toContainText(/simulated|sandbox/i);
});
