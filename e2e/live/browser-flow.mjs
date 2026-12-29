/**
 * Live testnet, real browser: two people who have never used Arbiter.
 * The buyer logs in, gets test USDC, pays for a question and reads the answer;
 * a verifier logs in, goes online, answers and withdraws. Two scripted
 * verifiers complete the quorum of three.
 *
 *   BACKEND_URL=http://localhost:4000 node e2e/live/browser-flow.mjs [screenshot dir]
 */
import assert from 'node:assert/strict';
import { chromium, devices } from '@playwright/test';
import { Keypair, onboard, login, goOnline, step } from './lib.mjs';

const BASE = process.env.BACKEND_URL || 'http://localhost:4000';
const shots = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome' });
const problems = [];
const stops = [];

async function person(name, path, options) {
  const page = await (await browser.newContext(options)).newPage();
  page.setDefaultTimeout(90_000);
  // Chrome also logs these two expected replies: 404 = wallet not on-chain yet, 402 = the price.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (402|404)/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  await page.goto(BASE + path);
  return page;
}
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

async function setUpWallet(page, name) {
  await page.locator('#btn-quick-start').click();
  await page.locator('#btn-onboard').click();
  await page.locator('#panel-onboard').waitFor({ state: 'hidden' });
  await page.locator('#btn-faucet').waitFor();
  step(`${name}: wallet ready`);
}

try {
  const buyer = await person('buyer', '/dashboard.html', { viewport: { width: 1280, height: 800 } });
  const verifier = await person('verifier', '/', { ...devices['iPhone 13'], defaultBrowserType: undefined });
  await setUpWallet(buyer, 'buyer');
  await setUpWallet(verifier, 'verifier');

  await buyer.locator('#btn-faucet').click();
  await buyer.locator('#paid-question').waitFor();
  step('buyer: has test USDC');
  await buyer.reload();
  await buyer.locator('#paid-question').waitFor();
  step('buyer: still logged in after a refresh');

  await verifier.locator('#btn-toggle').click();
  await verifier.locator('#worker-status[data-state="online"]').waitFor();
  for (const name of ['helper 1', 'helper 2']) {
    const kp = Keypair.random();
    await onboard(kp, name);
    stops.push(await goOnline(kp, await login(kp, 'workers'), 'Paris'));
  }

  await buyer.locator('#paid-question').fill('What is the capital of France? One word.');
  await buyer.locator('#paid-quote').click();
  await buyer.locator('#paid-pay').waitFor();
  step(`buyer: ${await buyer.locator('#paid-confirm').innerText().then((t) => t.split('\n')[0])}`);
  assert.match(await buyer.locator('#paid-people').innerText(), /3 people are online/);
  assert.equal(await buyer.locator('#btn-faucet').isVisible(), false, 'already claimed');
  await shot(buyer, 'buyer-price');
  await buyer.locator('#paid-pay').click();

  await verifier.locator('#answer-input').waitFor();
  await verifier.locator('#answer-input').fill('Paris');
  await shot(verifier, 'verifier-question');
  await verifier.locator('#btn-answer').click();
  step('verifier: answered');

  await buyer.locator('#paid-result').waitFor();
  const result = await buyer.locator('#paid-result').innerText();
  await shot(buyer, 'buyer-answer');
  assert.match(result, /Answered[\s\S]*Paris[\s\S]*3 of 3 people agreed/, result);
  step(`buyer: ${result.replace(/\s+/g, ' ')}`);

  await verifier.reload();
  await verifier.locator('#owed-amount', { hasText: /0\.[0-9]*[1-9]/ }).waitFor();
  step(`verifier: earned ${await verifier.locator('#owed-amount').innerText()}`);
  await verifier.locator('#btn-withdraw').click();
  await verifier.locator('#earnings-status', { hasText: /sent to your wallet/ }).waitFor();
  step(`verifier: ${await verifier.locator('#earnings-status').innerText()}`);
  await shot(verifier, 'verifier-withdrawn');
  assert.deepEqual(problems, [], 'console errors');
  console.log('LIVE BROWSER FLOW PASSED');
} catch (err) {
  for (const [i, ctx] of browser.contexts().entries()) await shot(ctx.pages()[0], `failed-${i}`);
  console.error(problems.join('\n'));
  throw err;
} finally {
  stops.forEach((stop) => stop());
  await browser.close();
}
