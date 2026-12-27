import { test, expect } from './fixtures.mjs';

const pages = ['/', '/dashboard.html', '/leaderboard.html', '/admin.html', '/welcome/'];
const viewports = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };

for (const [device, viewport] of Object.entries(viewports)) {
  test.describe(device, () => {
    test.use({ viewport });
    for (const path of pages) {
      test(`${path} loads clean and fits the screen`, async ({ page, baseURL }) => {
        const problems = [];
        page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
        page.on('pageerror', (e) => problems.push(`exception: ${e.message}`));
        page.on('requestfailed', (r) => r.url().startsWith(baseURL) && problems.push(`failed: ${r.url()}`));
        page.on('response', (r) => r.url().startsWith(baseURL) && r.status() >= 400 && problems.push(`${r.status()}: ${r.url()}`));

        const res = await page.goto(path, { waitUntil: 'networkidle' });
        expect(res.status()).toBe(200);
        await expect(page.getByRole('heading').first()).toBeVisible();
        const { content, screen } = await page.evaluate(() => {
          document.body.style.overflowX = 'visible'; // "hidden" would mask an overflow
          return { content: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth };
        });
        expect(content, 'page is wider than the screen').toBeLessThanOrEqual(screen);
        expect(problems).toEqual([]);
      });
    }
  });
}
