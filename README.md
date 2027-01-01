# <img src="app/public/icons/logo.svg" width="36" alt="" /> Arbiter for law students

**Did the AI make that case up? Paste what it wrote and find out. Then put money behind the answer.**

**For law students.** In a [2026 survey of UK undergraduates](https://www.hepi.ac.uk/reports/student-generative-ai-survey-2026/), 94% said
they use generative AI to help with assessed work. Chatbots invent cases, and a made-up case in an essay
looks exactly like a real one. It catches professionals too: [2,478 court cases worldwide](https://www.damiencharlotin.com/hallucinations/)
have been tracked where someone relied on AI-made material.

Arbiter checks each case, and then does what other checkers we found do not: it lets anyone **try to prove it
wrong for money**. A Stellar contract holds the full payout before the promise is made.

## How it works

1. **Paste** your draft. Arbiter opens each UK case at the National Archives or the Upper
   Tribunal, and compares the name and the quoted words with the real judgment.
2. **See** one of three answers: *This is real*, *Do not use this*, or *We could not confirm this*.
   A case we cannot find is never called fake.
3. **Back it.** For $1 of test money, a contract sets aside $50 for you and $10 for whoever proves us wrong.
4. **Hunt.** A stranger who thinks we slipped up puts down a $2 bond and says where to look. If
   they are right, both are paid. If not, the bond is lost.

Nobody is ever paid for agreeing. That is the point: paying people to agree gets you agreement,
and paying them to find mistakes gets you the mistakes.

## Why Stellar

- **The promise is funded before it is made.** The contract refuses to sell cover unless the whole
  $60 is free in the pool, then reserves it. Anyone can read the pool.
- **The judge cannot steal.** The judging key can only say "right" or "wrong" about one named
  challenge. Who is paid, and how much, was fixed when the contract was deployed.
- **Nobody needs to know it is Stellar.** The account is made in the browser and network fees are
  sponsored, so a first-time user holds no XLM. A $1 fee only makes sense where a transfer costs almost nothing.

| On testnet | |
|---|---|
| `claim-cover` contract | [`CC6UQOIB…WH6C4DU`](https://stellar.expert/explorer/testnet/contract/CC6UQOIBRMLJCTBNVYAZMVFZANMKODB7N66IXD65IYQYI2M7FWH6C4DU) |
| A challenge that failed, on a real case | [the decision on Stellar](https://stellar.expert/explorer/testnet/tx/7ca1535000eda232c6de78cf0060f22c49998b3967acb6793b959f186c501375) |
| A challenge that won, on an error we planted | [the payout on Stellar](https://stellar.expert/explorer/testnet/tx/edcf5b256590bbcff649ba2cafa5039a5822f5fa872a8143e65f8e0705e9d6e3) |

The planted run is a drill: we fed the checker a false record on purpose, to prove a hunter really gets paid.

## Run it

Needs Node 22.

```sh
cd app && npm install && npm run build && cd ../backend && npm ci
DEMO_ONLY=true HOME_PAGE=uk.html npm start    # http://localhost:4000: the checker, no keys needed
```

With money (Stellar testnet; also needs the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) and Rust):

```sh
e2e/live/new-testnet-stack.sh ~/arbiter.env    # a new key and test money. The file holds a secret
e2e/live/new-cover-contract.sh ~/arbiter.env   # the payout contract, with a pool of 300
set -a; . ~/arbiter.env; set +a
cd backend && HOME_PAGE=uk.html npm start      # hunters' page: /hunt.html
```

## Test it

```sh
cargo test -p claim-cover     # the payout contract, including random histories that check no money is lost
cd backend && npm test
cd app && npm test
cd e2e && npm ci && npm test  # real browsers, no network
```

`e2e/live/cover-flow.mjs` plays the whole story on testnet with two real browsers.

## What to know before trusting it

- **Test money only.** The contract refuses to deploy anywhere but testnet. Real payouts may count
  as insurance and would need legal advice first.
- **We are the judge**, and we lose money when a hunter wins. The contract limits what the judge can
  do but does not remove that conflict. Real money needs an independent judge.
- It checks that a case is real and says those words. It does **not** check whether the case supports your argument or is still the law.
- It covers UK cases (and US ones at `/check.html`). It cannot check books, journal articles or other subjects yet.
- The same check works for people representing themselves in court.
- Many real judgments are not online, and Acts of Parliament are not checked yet.
- We are asking the National Archives whether this use needs a licence, and will not launch publicly before they answer.

What is promised, who must be trusted and how it can be attacked: [docs/backed-claims.md](docs/backed-claims.md).

## What is new

Built for Stellar Hacks: Full Orbit, from 28 December 2026: the UK checker (`backend/src/ukCases.js`,
`ukCitations.js`), the payout contract (`contracts/claim-cover`), cover and hunting (`backend/src/covers.js`,
`app/hunt.html`), a check on US citations (`/check.html`), and the test drills.

Older: accounts, sponsored fees and the original paid-question product (`contracts/oracle-escrow`), which
still runs at `/index.html` and `/dashboard.html`. Its story is in [docs/history.md](docs/history.md).

Written with AI coding help (Claude). Licence: Apache 2.0.
