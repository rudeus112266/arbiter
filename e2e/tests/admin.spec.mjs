import { test, expect } from './fixtures.mjs';

const json = (body, status) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function enter(page) {
  await page.goto('/admin.html');
  await page.getByLabel('Admin token').fill('some-token');
  await page.getByRole('button', { name: 'Enter' }).click();
}

test('a server with no admin token says so instead of showing an empty console', async ({ page }) => {
  await enter(page); // the test server has no ADMIN_TOKEN
  await expect(page.getByRole('status')).toContainText('Could not load Overview: admin console not configured');
  await expect(page.getByText('Fee revenue (settled)')).toBeHidden();
  await page.getByRole('button', { name: 'Workers' }).click();
  await expect(page.getByRole('status')).toContainText('Could not load Workers');
});

test('a rejected token returns to the login form', async ({ page }) => {
  await page.route('**/admin/*', (r) => r.fulfill(json({ error: 'unauthorized' }, 401)));
  await enter(page);
  await expect(page.getByText('That token was rejected')).toBeVisible();
  await expect(page.getByLabel('Admin token')).toBeVisible();
});
