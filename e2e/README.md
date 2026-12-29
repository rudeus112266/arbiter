# e2e/

Browser tests that prove the whole product works from one origin: the backend
serving the app at `/` and the landing page at `/welcome/`, as in the Docker image.

```sh
npm install --prefix ../backend && npm install --prefix ../app   # once
npm install
npm test
```

`npm test` builds the app into a temporary directory, copies the backend and
landing page next to it, starts the backend on a free port with a throwaway
environment, and removes all of it afterwards. It reads no backend `.env` and needs
no network: Horizon and Soroban are stubbed, and a request to any other host fails
the test. It uses the installed Google Chrome; set `E2E_CHANNEL=chromium` to use
Playwright's own build (`npx playwright install chromium`).

| Spec | Covers |
| --- | --- |
| `landing.spec.mjs` | demo results and their labels, every error state, next step into the app |
| `dashboard.spec.mjs` | free sandbox question with no wallet |
| `pages.spec.mjs` | every page on phone and desktop: no errors, no failed requests, no overflow |
| `paid.spec.mjs` | paid form before paying: refund wording, people online, refused price |
| `admin.spec.mjs` | no admin token on the server, rejected token |
| `login.spec.mjs` | new wallet, refresh, log out, come back, restore from a key, wrong key |

`npm run test:live` is separate: it moves test money on Stellar testnet through a
running backend. Read `live/paid-flow.mjs` before you run it.
