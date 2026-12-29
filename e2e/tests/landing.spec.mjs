import { test, expect } from './fixtures.mjs';

const QUESTION = 'Does Soroban support reentrant contract calls?';
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function ask(page, question = QUESTION) {
  await page.getByLabel('Your question').fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
}

/** Answers the sandbox call, then every poll with `job`. */
async function mockJob(page, job) {
  await page.route('**/oracle/sandbox', (r) => r.fulfill(json({ statusUrl: '/oracle/1' }, 202)));
  await page.route('**/oracle/1', (r) => (typeof job === 'function' ? job(r) : r.fulfill(json(job))));
}

test.beforeEach(async ({ page }) => {
  const res = await page.goto('/welcome/');
  expect(res.status(), 'the backend serves the landing page').toBe(200);
});

test('the main button leads to the demo, which returns a labelled result and a next step', async ({ page }) => {
  await page.getByRole('link', { name: 'Try the free demo' }).first().click();
  await expect(page.getByLabel('Your question')).toBeFocused();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press('Enter');

  const result = page.getByRole('status');
  await expect(result).toContainText('Simulated result');
  await expect(result).toContainText('Nobody researched your question');
  await result.getByRole('link', { name: 'Ask human verifiers in the app' }).click();
  await expect(page).toHaveURL(/\/dashboard\.html$/);
  await expect(page.getByLabel('Your question').filter({ visible: true })).toBeVisible();
});

test('the result is on screen on a phone, even when the question box is at the bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' }); // no smooth scroll to wait for
  // Where typing leaves the page when it interrupts the jump from "Try the free demo".
  await page.getByLabel('Your question').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.getByLabel('Your question').focus();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press('Enter');
  const result = page.getByRole('status');
  await expect(result).toContainText('Simulated result');
  await expect(result).toBeInViewport({ ratio: 1 });
});

test('an AI draft is labelled as one', async ({ page }) => {
  await mockJob(page, { status: 'settled', outcome: 'resolved', answer: 'No.', confidence: 0.82, reconciliationMethod: 'llm-draft' });
  await ask(page);
  const result = page.getByRole('status');
  await expect(result).toContainText('AI draft');
  await expect(result).toContainText('not checked by a person');
  await expect(result).toContainText('82%');
});

test('a refund shows its reason', async ({ page }) => {
  await mockJob(page, { status: 'settled', outcome: 'refunded', reason: 'no workers answered in time (simulated)' });
  await ask(page);
  await expect(page.getByRole('status')).toContainText('Simulated refund');
  await expect(page.getByRole('status')).toContainText('no workers answered in time');
});

test('answers are shown as text, never as HTML', async ({ page }) => {
  await mockJob(page, { status: 'settled', outcome: 'resolved', answer: '<img src=x onerror=alert(1)>' });
  await ask(page);
  await expect(page.getByRole('status')).toContainText('<img src=x');
  await expect(page.getByRole('status').locator('img')).toHaveCount(0);
});

const failures = {
  'rate limited': [(r) => r.fulfill(json({ error: 'slow down' }, 429)), 'Too many demo questions'],
  'question rejected': [(r) => r.fulfill(json({ error: 'nope' }, 400)), 'could not accept that question'],
  'host answers with HTML': [(r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Application not found</h1>' }), 'not responding'],
  'server error': [(r) => r.fulfill(json({ error: 'x' }, 500)), 'not responding'],
  'network down': [(r) => r.abort(), 'not responding'],
};
for (const [name, [handler, message]] of Object.entries(failures)) {
  test(`asking while the API is failing: ${name}`, async ({ page }) => {
    await page.route('**/oracle/sandbox', handler);
    await ask(page);
    await expect(page.getByRole('status')).toContainText(message);
    await expect(page.getByRole('button', { name: 'Ask', exact: true })).toBeEnabled();
  });
}

test('a job that disappears while polling is an error, not a result', async ({ page }) => {
  await mockJob(page, (r) => r.fulfill(json({ error: 'unknown job' }, 404)));
  await ask(page);
  await expect(page.getByRole('status')).toContainText('not responding');
});

test('a job that never settles times out', async ({ page }) => {
  await page.clock.install();
  await mockJob(page, { status: 'awaiting_workers' });
  await ask(page);
  await expect(page.getByRole('status')).toContainText('Getting a demo answer');
  await page.clock.runFor(1_000);
  await page.clock.fastForward(61_000);
  await expect(page.getByRole('status')).toContainText('took too long');
});

test('an empty question asks for one', async ({ page }) => {
  await ask(page, '   ');
  await expect(page.getByRole('status')).toContainText('Type a question first');
});

test('hosted on its own with no backend set, it says so and hides app links', async ({ page }) => {
  // Same files, but config.js as it behaves outside /welcome/.
  await page.route('**/welcome/config.js', (r) =>
    r.fulfill({ contentType: 'text/javascript', body: 'window.ARBITER_CONFIG = { apiBase: "", appBase: "" };' }));
  await page.reload();
  await expect(page.getByRole('link', { name: 'Leaderboard' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Start verifying' })).toHaveCount(0);
  await ask(page);
  await expect(page.getByRole('status')).toContainText('not connected to this page yet');
});

test('config.js uses the page origin only under /welcome/', async ({ page, baseURL }) => {
  const apiBase = () => page.evaluate(() => window.ARBITER_CONFIG.apiBase);
  expect(await apiBase()).toBe(baseURL);
  await page.goto('/leaderboard.html');
  await page.addScriptTag({ url: '/welcome/config.js' });
  expect(await apiBase()).not.toBe(baseURL);
});

test('going back with the keyboard never leaves the focus under the sticky header', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // no smooth scroll to wait for
  await page.getByRole('contentinfo').getByRole('link', { name: 'FAQ' }).focus();
  const covered = [];
  for (let i = 0; i < 14; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const top = await page.evaluate(() => document.activeElement.closest('header') ? null : document.activeElement.getBoundingClientRect().top);
    if (top !== null && top < 88) covered.push(await page.evaluate(() => document.activeElement.textContent.trim().slice(0, 40)));
  }
  expect(covered).toEqual([]);
});

test('the menu opens and closes on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = page.getByRole('button', { name: 'Toggle navigation menu' });
  await toggle.click();
  await expect(page.getByRole('link', { name: 'Pricing' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'Pricing' })).toBeHidden();
  await expect(toggle).toBeFocused();
});

test('the AI draft tier says when this server cannot offer it', async ({ page }) => {
  await page.route('**/config', (r) => r.fulfill(json({ instantAvailable: false })));
  await page.reload();
  await expect(page.getByText('Not available right now')).toBeVisible();

  await page.route('**/config', (r) => r.fulfill(json({ instantAvailable: true })));
  await page.reload();
  await expect(page.getByText('Not available right now')).toBeHidden();
});
