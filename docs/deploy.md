# Deploy the testnet launch (one container + Redis)

The `Dockerfile` serves everything from one origin: the app at `/`, the landing page at
`/welcome/`, and the API. No CORS or frontend URL configuration is needed.

1. **Contract.** `e2e/live/new-testnet-stack.sh ~/arbiter-testnet.env` creates a platform key,
   test USDC and a contract from the current source. The file holds a secret: keep it out of git.
   (The older contract `CDEZRLCB…5W36` predates `withdraw(amount)`: verifiers cannot withdraw from
   it with this app.)
2. **Host.** Create a project with a Redis service and a service built from this Dockerfile.
3. **Variables** on the service: every line of the file from step 1, plus
   - `REDIS_URL`: required. Without it a restart forgets open questions, and buyers wait for the
     contract's own timeout refund.
   - `TRUST_PROXY=1`: behind one proxy (Railway, Fly, Render). Without it all visitors share one rate limit.
   - `ALLOWED_ORIGINS=https://<your domain>`
   - `LOG_FORMAT=json`
   - `ANTHROPIC_API_KEY`: optional. Without it, answers are compared word for word, the Instant
     tier is off and the free demo returns simulated answers.
4. **Run one instance.** Open questions and verifier connections live in memory.
5. **Verify:** `BACKEND_URL=https://<your domain> npm run test:live` in `e2e/`, then open the site on your phone.

**Rollback:** redeploy the previous image. Payments are safe across a restart: the server finishes
open questions within a few minutes, and the contract lets anyone refund after its time limit.

**Watch:** outcomes `refund_pending_timeout` and `settlement_unconfirmed` in the logs, the platform
account's XLM balance (it pays every fee), and answered vs refunded questions in `/stats`.
