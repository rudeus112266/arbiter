import { test, expect } from './fixtures.mjs';

const start = (page) => page.getByRole('button', { name: 'Start in this browser' });
const logOut = (page) => page.getByRole('button', { name: 'Log out' });
const address = (page) => page.getByTitle(/^G[A-Z2-7]{55}$/); // the page shows it shortened
const mine = (page) => address(page).getAttribute('title');

async function openRestore(page) {
  await page.goto('/');
  await expect(start(page)).toBeEnabled();
  await page.getByText('I have a secret key from another device').click();
}

test('a new wallet logs in, a refresh keeps it, log out ends it, and it can come back', async ({ page }) => {
  await page.goto('/dashboard.html');
  const session = page.waitForResponse((r) => /\/(workers|payers)\/G\w+\/session$/.test(r.url()) && r.request().method() === 'POST');
  await start(page).click();
  expect((await session).status()).toBe(200);
  await expect(address(page)).toBeVisible();
  const me = await mine(page);

  await page.reload();
  await expect(page.getByTitle(me)).toBeVisible();

  // The worker console shares the login.
  await page.goto('/');
  await expect(page.getByTitle(me)).toBeVisible();
  await logOut(page).click();
  await expect(address(page)).toBeHidden();
  await page.reload();
  const comeBack = page.getByRole('button', { name: /^Continue as G/ });
  await expect(comeBack).toBeEnabled();
  await expect(address(page)).toBeHidden();

  await comeBack.click();
  await expect(page.getByTitle(me)).toBeVisible();
});

test('a saved key restores the same address in another browser', async ({ page, browser, baseURL }) => {
  await page.goto('/');
  await start(page).click();
  await expect(address(page)).toBeVisible();
  const me = await mine(page);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const secret = page.getByLabel('Secret key', { exact: true });
  await expect(secret).toHaveValue(/^S[A-Z2-7]{55}$/);
  const key = await secret.inputValue();

  const other = await browser.newContext({ baseURL, serviceWorkers: 'block' });
  try {
    await other.route((url) => url.origin !== baseURL, (r) => r.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, json: {} }));
    const fresh = await other.newPage();
    await openRestore(fresh);
    await fresh.getByLabel(/^Secret key \(starts with S\)/).fill(key);
    await fresh.getByRole('button', { name: 'Restore wallet' }).click();
    await expect(fresh.getByTitle(me)).toBeVisible();
  } finally {
    await other.close();
  }
});

test('a wrong key is refused and nobody is logged in', async ({ page }) => {
  await openRestore(page);
  await page.getByLabel(/^Secret key \(starts with S\)/).fill('SNOTAKEY');
  await page.getByRole('button', { name: 'Restore wallet' }).click();
  await expect(page.locator('#restore-status')).not.toBeEmpty();
  await expect(address(page)).toBeHidden();
  await expect(start(page)).toBeEnabled();
});
