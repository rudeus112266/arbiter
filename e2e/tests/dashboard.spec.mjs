import { test, expect } from './fixtures.mjs';

test('a visitor with no wallet gets an answer labelled as a sandbox one', async ({ page }) => {
  await page.goto('/dashboard.html');
  // The paid form has the same field but stays hidden until login.
  const form = page.locator('form').filter({ has: page.locator('textarea:visible') });
  await form.getByLabel('Your question').fill('What year did Stellar launch?');
  await form.getByRole('button').click();
  const answer = page.getByText(/consensus answer for: "What year did Stellar launch\?"/);
  await expect(answer).toBeVisible();
  await expect(page.getByRole('status').filter({ visible: true, hasText: /simulated|sandbox/i })).not.toHaveCount(0);
});
