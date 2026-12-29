# Phone app loop — DO → TEST → REVIEW → VERIFY until it works on a real phone

Goal: Arbiter's worker console and payer pages are usable on a phone as an installable web app (PWA), backed by a live testnet backend, end to end.

Mainnet is out of scope for this loop. Gate list for mainnet is at the bottom.

## Definition of done (all must be true)
1. One public HTTPS URL serves the app and the API from the same origin.
2. On a 390×844 phone viewport, every page (worker console, dashboard, leaderboard, admin) has no horizontal scroll, no clipped controls, and tap targets of at least 44px.
3. Chrome reports zero installability errors; the manifest has 192/512 and maskable icons; iOS has apple-touch-icon and standalone meta.
4. Payer path works on the phone: the sandbox ask returns an answer with no wallet.
5. Worker path works on the phone: quick-start local wallet → session → connected to the live dispatch stream.
6. Backend health: `/health` 200 and `/stats` 200 on the live URL, Redis connected, logs show no errors for the flows above.
7. You open the URL on your own phone, install it to the home screen, and do steps 4–5.

## Each iteration
- DO: the smallest slice that moves one item above from red to green.
- TEST: backend `npm test`, app `npm run build`, contract `cargo test`, plus a test for the new behavior.
- REVIEW: `/code-review` on the slice's commits; fix, then TEST again.
- VERIFY: headless Chrome with phone emulation against the live URL (screenshots, console errors, installability), plus live read-only API calls. Record what was and wasn't verified.
- Record the result in the table below, then pick the next red item.

## Slices
| # | Slice | Items | Status |
|---|-------|-------|--------|
| 1 | Same-origin backend URL, PWA icons/manifest/meta, offline fallback | 1, 3 | |
| 2 | Mobile layout fixes found by phone screenshots | 2 | |
| 3 | Dockerfile + Railway testnet deploy (backend + Redis, app served by backend, trust proxy) | 1, 6 | |
| 4 | Live phone-emulated E2E: sandbox ask, local-wallet worker connect | 4, 5 | |
| 5 | Real-phone check by you | 7 | |

## Mainnet gates (not part of this loop)
- Split keys: contract admin behind multisig, separate payout and fee-bump keys, hot keys in KMS.
- Contract: fix timeout overflow and bound admin `charge`/slash powers; external audit.
- `@stellar/stellar-sdk` 17.x upgrade so `npm audit` is clean.
- Monitoring and alerts on payouts, fee-payer balance and signer changes; tested pause runbook.
- Rotate every key that was ever used on a public deployment.
