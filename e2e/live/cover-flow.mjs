/**
 * Live testnet, two real browsers: someone puts test money behind a UK case,
 * a stranger challenges it, the judge decides, and Stellar moves the money.
 *
 *   BACKEND_URL=... ADMIN_TOKEN=... node e2e/live/cover-flow.mjs genuine [shots dir]
 *   BACKEND_URL=... ADMIN_TOKEN=... node e2e/live/cover-flow.mjs planted [shots dir]
 *
 * genuine: a real case, so the challenge is rejected and the hunter loses the bond.
 * planted: run the server with UK_ARCHIVE_URL=http://127.0.0.1:4699. This script
 * then plays an archive that wrongly lists a case, and the hunter must be paid.
 * Restart that server before a second planted run: it remembers judgments for an hour.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium, devices } from '@playwright/test';
import { api, ok, step, usdc as readUsdc } from './lib.mjs';

/** Only a read, so a dropped connection is worth another look. */
async function usdc(address, tries = 5) {
  try {
    return await readUsdc(address);
  } catch (err) {
    if (tries <= 1) throw err;
    await new Promise((r) => setTimeout(r, 2000));
    return usdc(address, tries - 1);
  }
}

const BASE = process.env.BACKEND_URL;
const [mode, shots] = process.argv.slice(2);
assert.ok(['genuine', 'planted'].includes(mode), 'say genuine or planted');
const planted = mode === 'planted';
const tag = Date.now().toString(36);
const words = `the planted sentence ${tag} was never said by any court`;
const draft = planted
  ? `“${words}” Smith v Jones [2016] UKSC 9999.`
  : `“The first concerns the significance of sections 32 and 33 of that Act” Hesham Ali v SSHD [2016] UKSC 60 at [1]. (${tag})`;
const archive = planted && createServer((req, res) => {
  if (req.url !== '/uksc/2016/9999/data.xml') return res.writeHead(404).end();
  return res.end(`<x><FRBRname value="Smith v Jones"/><uk:cite>[2016] UKSC 9999</uk:cite><judgmentBody><p>${words}</p></judgmentBody></x>`);
}).listen(4699, '127.0.0.1');

const browser = await chromium.launch({ channel: 'chrome' });
const problems = [];
async function person(name, path, options) {
  const page = await (await browser.newContext(options)).newPage();
  page.setDefaultTimeout(120_000);
  // 404: Chrome reports that a new account is not on the network yet.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  await page.goto(BASE + path);
  return page;
}
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${mode}-${name}.png`, fullPage: true });
const addressOf = (page) => page.evaluate(() => Object.values(localStorage).join(' ').match(/\bG[A-Z2-7]{55}\b/)?.[0]);
const admin = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

try {
  const buyer = await person('buyer', '/uk.html', { viewport: { width: 1280, height: 900 } });
  await buyer.getByLabel('What the AI wrote').fill(draft);
  await buyer.getByRole('button', { name: 'Check it' }).click();
  await buyer.getByText('This is real').waitFor();
  await buyer.getByText(/Take the \$50 cover/).click();
  await buyer.getByLabel(/I agree/).check();
  await shot(buyer, '1-before-paying');
  await buyer.getByRole('button', { name: /Pay \$1/ }).click();
  await buyer.getByText('Covered until').or(buyer.locator('article [data-kind=error]')).waitFor();
  await buyer.getByText('Covered until').waitFor({ timeout: 1000 });
  await shot(buyer, '2-covered');
  step('buyer: covered');

  const covers = ok(await api('GET', '/covers'), 200, 'list').covers;
  const cover = covers.find((c) => c.claim.quotes[0]?.includes(planted ? tag : 'sections 32 and 33'));
  assert.ok(cover, 'the cover is on the public list');

  const hunter = await person('hunter', '/hunt.html', { ...devices['iPhone 13'], defaultBrowserType: undefined });
  const card = hunter.getByRole('article').filter({ hasText: planted ? tag : 'sections 32 and 33' });
  await card.getByText('This is wrong', { exact: true }).click();
  await card.getByLabel('What is wrong?').selectOption('not_in_opinion');
  await card.getByLabel('Where should we look').fill('I read the judgment from start to end and these words are not in it.');
  await shot(hunter, '3-challenge');
  await card.getByRole('button', { name: /Put down \$2/ }).click();
  await hunter.getByText('Your challenge is in').waitFor();
  step('hunter: challenged');
  const [buyerAt, hunterAt] = [await addressOf(buyer), await addressOf(hunter)];
  const before = [await usdc(buyerAt), await usdc(hunterAt)];

  const open = ok(await api('GET', '/admin/covers', null, admin), 200, 'challenges').challenges.find((c) => c.id === cover.id);
  ok(await api('POST', `/admin/covers/${cover.id}/decision`, { decision: planted ? 'uphold' : 'reject', evidence: open.evidence }, admin), 200, 'decision');
  step(`judge: ${planted ? 'the hunter is right' : 'the case is real'}`);
  const change = planted ? [50, 12] : [0, 0];
  for (let i = 0; i < 15; i += 1) {
    if (await usdc(buyerAt) === before[0] + change[0] && await usdc(hunterAt) === before[1] + change[1]) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assert.deepEqual([await usdc(buyerAt), await usdc(hunterAt)], [before[0] + change[0], before[1] + change[1]], 'the money moved as promised');
  step(`paid: buyer +${change[0]}, hunter +${change[1]}`);

  await hunter.reload();
  await hunter.getByText(planted ? 'You were right. $12' : 'We did not agree, so you lost your $2').waitFor();
  await shot(hunter, '4-result');
  assert.deepEqual(problems, [], 'no errors in either browser');
  console.log(JSON.stringify({ mode, cover: cover.id, buyer: buyerAt, hunter: hunterAt }));
  step('PASS');
} catch (err) {
  for (const page of browser.contexts().flatMap((c) => c.pages())) console.error(page.url(), await page.locator('[role=status]').allInnerTexts().catch(() => ''));
  console.error(problems);
  throw err;
} finally {
  await browser.close();
  archive?.close?.();
}
