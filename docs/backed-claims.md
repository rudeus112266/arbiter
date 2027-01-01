# Backed claims: what the $50 means

**Status: test money only.** The code refuses to run on any network but Stellar
testnet and is off unless `COVER_ENABLED=true`. With it off, nothing stands
behind the "$50" and the page says so.

## The promise

For 30 days, for one citation in one draft:

1. a case starts at that volume, reporter and page,
2. it has that name (as cited, allowing usual abbreviations) and was decided in that year,
3. the court's opinion contains the quoted words (apart from changes you marked
   with `[ ]` or `…`).

**Not covered, so never grounds for a payout:** whether the quote is used
fairly, whether the case supports your argument, whether it is still good law,
page numbers inside the opinion, and second citations to the same case. We do
not offer cover when the draft gives no year, or says the words come from a
dissent or concurrence, because then the promise above would not fit.

For a UK case the promise is the same, with the neutral citation in place of volume and page, and
the published judgment in place of the court's opinion, with two differences. The name covered is the
archive's own, not the draft's. No year is promised, because a case can be decided in one year and
numbered in the next. A tribunal citation without its chamber gets no offer, because two cases can share it. Only a case we marked "This is real" can be
covered: the name matched, and so did every quote we checked.

## What proves it wrong

The published opinion in the cited reporter. A hunter picks one ground (no such
case there / different name / different year / words not in the court's opinion),
says where to look, and may add a link. If our archive's scan and the official
reporter differ, the official reporter wins. A typographical difference that
does not change a word (spacing, hyphens, quote marks, capitals) is not enough.

## The flow

| Step | Money (defaults; fixed for good when the contract is deployed) |
|---|---|
| Buyer takes cover | pays 1. The contract moves 50 + 10 from free to reserved, or refuses |
| Hunter challenges | posts a bond of 2 |
| Upheld | buyer gets 50, hunter gets 10 plus the bond back |
| Rejected | the bond goes to the pool; the cover runs on |
| 30 days pass | the 60 goes back to the free pool. Anyone can trigger this |

Hunters earn only from an upheld challenge. There is no reward for agreeing.

- **One challenge at a time, first come first served.** Its text is not shown to
  other hunters, so it cannot be copied. If it is rejected, anyone else can try.
- **The clock stops while a challenge is open.** The cover gets that time back
  afterwards, so a challenge open on day 30 is still decided, and nobody can use
  a junk challenge to run out the clock on a real one.
- **If nobody judges within 7 days**, anyone can close the challenge. The hunter
  gets the bond back (the contract refuses a rejection from then on), no reward is paid, and the cover carries on with the time
  it had left. Silence therefore never pays for something unproven, and never
  releases the reserved money while challenges keep coming. It also means a
  buyer with a wrong citation and an absent judge gets nothing. We accept that
  for test money; it is not good enough for real money.

## Who judges, and who must be trusted

**We do.** One key held by the platform judges every challenge, a person decides,
and we lose money each time we decide against ourselves. That is a conflict of
interest, and no code here removes it. Real money needs an independent judge.

What the contract stops the judging key from doing, even if it is stolen:

- it cannot name who is paid or how much: only the recorded buyer and hunter,
  only the amounts fixed at deployment, once
- it can only judge the exact challenge it names, while that challenge is open
- it cannot take money out of the pool directly. Only the backer's address can, only to
  itself, and never money that is reserved, held as a bond, or owed

What it still can do: reject a good challenge, uphold a bad one, or approve cover
on a citation nobody checked. The most a stolen key can lose is the pool, by
approving covers and upholding challenges between its own accounts. It should
never hold more than we can lose. If the backer and the judge are the same key
(they are in the test script by default), that separation is on paper only.

On our server the judging key is used by whoever holds `ADMIN_TOKEN`, so that
token is as powerful as the key for judging.

There is no way to change the judge, the amounts or the backer afterwards. A
lost judging key means no more payouts; deploy a new contract.

Also trusted: Harvard's archive for the first check, the issuer of the test
money, and our server for showing hunters the real text (they can check it: the
fingerprint in the contract is the SHA-256 of the exact text shown).

## Planted claims

A buyer and a hunter can be the same person. The contract refuses the same
address twice, which stops nobody: addresses are free.

- The server only covers a citation its own check backed, no more than 30 minutes
  ago, and seals the exact text. A buyer cannot say "backed" or alter it.
- So the only way to profit is to find a citation our check gets wrong. That pays
  50 + 10 for a fee of 1. **This risk remains**: it is a bug bounty we pay in full.
- What limits it: each exact claim pays at most once, ever; three live covers per
  address; and nothing can be lost beyond the pool. Small changes to a quote make
  a different claim, and new addresses are free, so the pool is the real limit.
- Before real money: identify buyers, cap per person and per case, delay payouts,
  and stop selling cover on a case as soon as one claim on it falls.

## Privacy

The pasted draft is never stored. Nothing is kept from a check unless the buyer
takes cover, and before that the page shows exactly what will become public:

- the citation, case name, year and quoted words, visible to anyone, with the
  end date. Not the buyer's name or address, and none of the rest of the draft
- permanently, on the public test network: the buyer's account address, the
  amounts, and the fingerprint. Whoever has seen the text can match the two

If the buyer never pays, the text is deleted within about 20 minutes. When a cover
ends it leaves the public list, and our copy is deleted after 90 days (with Redis).
A hunter's explanation is seen only by whoever judges.

A quote and a citation can themselves reveal what a lawyer is working on. The
page says so.

## Judging a challenge

There is no screen for this yet. Read the official reporter, then:

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" $SERVER/admin/covers
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"decision":"uphold","evidence":"<evidence from the list>"}' $SERVER/admin/covers/<id>/decision
```

`decision` is `uphold` or `reject`. It is final. Repeating it is harmless.

## Trying it on testnet

```sh
e2e/live/new-testnet-stack.sh /safe/place/stack.env      # new key, test money, old escrow
e2e/live/new-cover-contract.sh /safe/place/stack.env 300 # cover contract with a pool of 300
```

Start the backend with that file. `COVER_DAYS=0.01 JUDGE_DAYS=0.005` in front of the
second script makes a cover that runs out in about a quarter of an hour.
