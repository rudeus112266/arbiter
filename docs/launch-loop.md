# Launch loop: DO → TEST → REVIEW → VERIFY → IMPLEMENT NEXT

Goal: a stranger opens one URL on testnet, understands Arbiter, logs in, gets test money,
asks a paid question or answers one, and is never left stuck or misinformed about money.
Mainnet is out of scope (gates in `mobile-loop.md`). Starting state: `launch-baseline.md`.

## Done means all of these are true
1. Landing: every claim matches the code; the free ask returns a clearly labelled result.
2. Login: quick start or extension; survives refresh; log out; restore from a secret key.
3. Money in: a new user gets test USDC inside the app, once, with no XLM.
4. Buyer: price shown before paying; pays once even if the tab closes; gets an answer or a full refund.
5. Verifier: goes online, survives a network blip, answers, is credited, withdraws.
6. No payout without a majority of the quorum that was paid for.
7. Backend: no request can crash it; bad input gets a 4xx in JSON; a restart strands no payment.
8. Every page at 390×844 and 1280×800: no console errors, no horizontal scroll, strict CSP.
9. Hosted at one HTTPS URL with Redis, and `e2e/live/paid-flow.mjs` passes against that URL.
10. The owner has completed the flow on their own phone.

## One pass
1. DO: take the first red item; smallest slice that turns it green; one concern per commit.
2. TEST: the changed module's tests while iterating, then all suites side by side:
   `backend: npm test` · `app: npm test && npm run build` · `cargo test -p oracle-escrow` · `e2e: npm test`
3. REVIEW: read the diff as an attacker and as a first-time user. Money, auth, injection,
   idempotency, and wording that promises more than the code does. Fix, then back to TEST.
4. VERIFY: run the real thing: `e2e/live/paid-flow.mjs` on testnet and the app in a browser.
5. IMPLEMENT NEXT: record the evidence below, pick the next red item, repeat.

Stop when all items are green, when the same item fails three times, or when the next step
is one only the owner can take (hosting account, push, mainnet).

## Evidence
| Item | Status | Evidence |
|---|---|---|
| 1 Landing | green | browser tests; the AI tier says so when the server cannot offer it |
| 2 Login | green | browser tests: new wallet, refresh, log out, restore, wrong key |
| 3 Money in | green | live testnet: sponsored setup and 5 test USDC in a real browser |
| 4 Buyer | green | live testnet: price, payment, answer in a real browser; refunds covered by tests |
| 5 Verifier | green | live testnet: answered on a phone-sized screen, credited, withdrew |
| 6 Quorum | green | backend tests; one person with several wallets is not prevented (mainnet gate) |
| 7 Backend | green | backend suite, including restart recovery and lost network replies |
| 8 Pages | green | browser tests at both sizes; no console errors in the live browser run |
| 9 Hosted | red | not deployed; image layout rehearsed without Docker, the image itself never built |
| 10 Owner's phone | red | needs item 9 |
