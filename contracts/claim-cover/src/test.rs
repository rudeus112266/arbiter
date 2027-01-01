#![cfg(test)]
extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger, MockAuth, MockAuthInvoke},
    IntoVal,
};
use std::{panic::AssertUnwindSafe, vec::Vec as StdVec};

const USDC: i128 = 10_000_000;
const FEE: i128 = USDC;
const COVER: i128 = 50 * USDC;
const REWARD: i128 = 10 * USDC;
const BOND: i128 = 2 * USDC;
const PROMISED: i128 = COVER + REWARD;
const DAY: u64 = 86_400;
const START: u64 = 1_790_000_000;
const WALLET: i128 = 1_000 * USDC;

struct T {
    env: Env,
    id: Address,
    token: Address,
    judge: Address,
    backer: Address,
    buyer: Address,
    hunter: Address,
    people: StdVec<Address>,
    signer: SigningKey,
}

fn terms(env: &Env, token: &Address, signer: &SigningKey) -> Terms {
    Terms {
        judge: Address::generate(env),
        backer: Address::generate(env),
        approver: BytesN::from_array(env, &signer.verifying_key().to_bytes()),
        token: token.clone(),
        fee: FEE,
        cover: COVER,
        reward: REWARD,
        bond: BOND,
        cover_secs: 30 * DAY,
        judge_secs: 7 * DAY,
        max_live_per_buyer: 3,
    }
}

fn testnet_env() -> Env {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.network_id = TESTNET_ID;
        l.timestamp = START;
    });
    env.mock_all_auths();
    env
}

/// A contract whose pool holds `pool`.
fn setup(pool: i128) -> T {
    let env = testnet_env();
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let token = sac.address();
    let signer = SigningKey::from_bytes(&[1; 32]);
    let terms = terms(&env, &token, &signer);
    let id = env.register(ClaimCover, (terms.clone(),));
    let (buyer, hunter) = (Address::generate(&env), Address::generate(&env));
    let people = std::vec![terms.backer.clone(), buyer.clone(), hunter.clone()];
    for p in &people {
        token::StellarAssetClient::new(&env, &token).mint(p, &WALLET);
    }
    let t = T { env, id, token, judge: terms.judge, backer: terms.backer, buyer, hunter, people, signer };
    if pool > 0 {
        t.c().fund(&t.backer, &pool);
    }
    t
}

impl T {
    fn c(&self) -> ClaimCoverClient<'_> {
        ClaimCoverClient::new(&self.env, &self.id)
    }
    fn balance(&self, who: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(who)
    }
    fn hash(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }
    fn wait(&self, secs: u64) {
        self.env.ledger().with_mut(|l| l.timestamp += secs);
    }
    fn person(&mut self) -> Address {
        let p = Address::generate(&self.env);
        token::StellarAssetClient::new(&self.env, &self.token).mint(&p, &WALLET);
        self.people.push(p.clone());
        p
    }
    fn approve(&self, buyer: &Address, id: u64, claim: &BytesN<32>, until: u64) -> BytesN<64> {
        let msg = self.env.as_contract(&self.id, || ClaimCover::approval_message(&self.env, buyer, id, claim, until));
        let bytes: StdVec<u8> = msg.iter().collect();
        BytesN::from_array(&self.env, &self.signer.sign(&bytes).to_bytes())
    }
    fn try_buy(&self, buyer: &Address, id: u64, claim: u8) -> Result<(), CoverError> {
        let (claim, until) = (self.hash(claim), self.env.ledger().timestamp() + 600);
        let ok = self.approve(buyer, id, &claim, until);
        flat(self.c().try_buy(buyer, &id, &claim, &until, &ok))
    }
    fn buy(&self, id: u64) {
        self.try_buy(&self.buyer, id, id as u8).unwrap();
    }
    fn try_challenge(&self, hunter: &Address, id: u64, evidence: u8) -> Result<(), CoverError> {
        flat(self.c().try_challenge(hunter, &id, &self.hash(evidence)))
    }
    fn status(&self, id: u64) -> Status {
        self.c().get_cover(&id).status
    }
    /// Every coin is accounted for: in the contract and overall.
    fn check_money(&self) {
        let p = self.c().get_pool();
        assert!(p.free >= 0 && p.reserved >= 0 && p.bonds >= 0 && p.owed >= 0, "{p:?}");
        assert_eq!(self.balance(&self.id), p.free + p.reserved + p.bonds + p.owed, "{p:?}");
        let everyone: i128 = self.people.iter().map(|a| self.balance(a)).sum();
        assert_eq!(everyone + self.balance(&self.id), WALLET * self.people.len() as i128);
    }
}

type Call<E> = Result<Result<(), E>, Result<CoverError, soroban_sdk::InvokeError>>;
fn flat<E: core::fmt::Debug>(r: Call<E>) -> Result<(), CoverError> {
    match r {
        Ok(v) => Ok(v.unwrap()),
        Err(e) => Err(e.expect("a contract error, not a trap")),
    }
}

// ---- the three endings -------------------------------------------------

#[test]
fn upheld_pays_the_buyer_and_the_hunter_and_nobody_else() {
    let t = setup(100 * USDC);
    t.buy(1);
    assert_eq!(t.c().get_pool(), Pool { free: 100 * USDC + FEE - PROMISED, reserved: PROMISED, bonds: 0, owed: 0 });
    t.check_money();
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    assert_eq!(t.c().get_pool().bonds, BOND);
    t.check_money();
    t.c().uphold(&1, &t.hash(9));
    assert_eq!(t.balance(&t.buyer), WALLET - FEE + COVER);
    assert_eq!(t.balance(&t.hunter), WALLET + REWARD);
    assert_eq!(t.balance(&t.judge), 0);
    assert_eq!(t.c().get_pool(), Pool { free: 100 * USDC + FEE - PROMISED, reserved: 0, bonds: 0, owed: 0 });
    assert_eq!(t.status(1), Status::Upheld);
    t.check_money();
}

#[test]
fn unchallenged_cover_expires_on_the_second_and_frees_the_reserve() {
    let t = setup(PROMISED);
    t.buy(1);
    t.wait(30 * DAY - 1);
    assert_eq!(flat(t.c().try_expire(&1)), Err(CoverError::StillRunning));
    t.wait(1);
    assert_eq!(t.try_challenge(&t.hunter, 1, 9), Err(CoverError::CoverEnded));
    t.env.set_auths(&[]); // anyone may do this, signed by nobody
    t.c().expire(&1);
    assert_eq!(t.c().get_pool(), Pool { free: PROMISED + FEE, ..Default::default() });
    assert_eq!(t.balance(&t.buyer), WALLET - FEE);
    t.check_money();
}

#[test]
fn rejected_challenge_costs_the_bond_and_another_hunter_can_still_win() {
    let mut t = setup(100 * USDC);
    let second = t.person();
    t.buy(1);
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    assert_eq!(t.try_challenge(&second, 1, 8), Err(CoverError::NotActive), "one at a time");
    t.c().reject(&1, &t.hash(9));
    assert_eq!(t.balance(&t.hunter), WALLET - BOND);
    assert_eq!(t.c().get_pool().reserved, PROMISED, "the cover still stands");
    t.check_money();
    t.try_challenge(&second, 1, 8).unwrap();
    t.c().uphold(&1, &t.hash(8));
    assert_eq!(t.balance(&second), WALLET + REWARD);
    assert_eq!(t.balance(&t.hunter), WALLET - BOND);
    t.check_money();
}

// ---- time --------------------------------------------------------------

#[test]
fn the_clock_stops_while_a_challenge_is_open() {
    let t = setup(100 * USDC);
    t.buy(1);
    let end = t.c().get_cover(&1).expires_at;
    t.wait(30 * DAY - 10); // ten seconds left
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    t.wait(5 * DAY); // well past the original end
    assert_eq!(flat(t.c().try_expire(&1)), Err(CoverError::NotActive), "cannot expire under a challenge");
    t.c().reject(&1, &t.hash(9));
    assert_eq!(t.c().get_cover(&1).expires_at, end + 5 * DAY);
    t.wait(9);
    t.try_challenge(&t.hunter, 1, 7).unwrap(); // the ten seconds were given back
    t.wait(DAY);
    t.c().uphold(&1, &t.hash(7)); // opened in time, so decided however late
    assert_eq!(t.balance(&t.buyer), WALLET - FEE + COVER);
    t.check_money();
}

#[test]
fn an_absent_judge_returns_the_bond_and_never_releases_the_reserve() {
    let t = setup(100 * USDC);
    t.buy(1);
    let end = t.c().get_cover(&1).expires_at;
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    t.wait(7 * DAY - 1);
    assert_eq!(flat(t.c().try_close_unjudged(&1)), Err(CoverError::JudgeStillHasTime));
    t.wait(1);
    t.env.set_auths(&[]);
    t.c().close_unjudged(&1);
    t.env.mock_all_auths();
    assert_eq!(t.balance(&t.hunter), WALLET, "bond back, no reward");
    assert_eq!(t.c().get_pool().reserved, PROMISED);
    let cover = t.c().get_cover(&1);
    assert_eq!((cover.status, cover.expires_at, cover.challenge), (Status::Active, end + 7 * DAY, Vec::new(&t.env)));
    assert_eq!(flat(t.c().try_uphold(&1, &t.hash(9))), Err(CoverError::NotChallenged));
    t.check_money();
}

#[test]
fn a_late_judge_can_still_pay_the_hunter_but_not_take_the_bond() {
    let t = setup(100 * USDC);
    t.buy(1);
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    t.wait(7 * DAY);
    assert_eq!(flat(t.c().try_reject(&1, &t.hash(9))), Err(CoverError::JudgeTooLate));
    t.c().uphold(&1, &t.hash(9));
    assert_eq!(t.balance(&t.hunter), WALLET + 10 * USDC);
    t.check_money();
}

// ---- paying twice --------------------------------------------------------

#[test]
fn a_finished_cover_cannot_be_settled_again_in_any_way() {
    for how in ["upheld", "expired"] {
        let t = setup(200 * USDC);
        t.buy(1);
        if how == "upheld" {
            t.try_challenge(&t.hunter, 1, 9).unwrap();
            t.c().uphold(&1, &t.hash(9));
        } else {
            t.wait(30 * DAY);
            t.c().expire(&1);
        }
        let (pool, buyer) = (t.c().get_pool(), t.balance(&t.buyer));
        t.wait(365 * DAY);
        let c = t.c();
        assert_eq!(flat(c.try_uphold(&1, &t.hash(9))), Err(CoverError::NotChallenged), "{how}");
        assert_eq!(flat(c.try_reject(&1, &t.hash(9))), Err(CoverError::NotChallenged), "{how}");
        assert_eq!(flat(c.try_close_unjudged(&1)), Err(CoverError::NotChallenged), "{how}");
        assert_eq!(flat(c.try_expire(&1)), Err(CoverError::NotActive), "{how}");
        assert_eq!(t.try_challenge(&t.hunter, 1, 8), Err(CoverError::NotActive), "{how}");
        assert_eq!(t.try_buy(&t.buyer, 1, 77), Err(CoverError::CoverExists), "{how}");
        assert_eq!((c.get_pool(), t.balance(&t.buyer)), (pool, buyer), "{how}");
        t.check_money();
    }
}

#[test]
fn a_late_or_repeated_decision_cannot_land_on_the_next_challenge() {
    let mut t = setup(100 * USDC);
    let second = t.person();
    t.buy(1);
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    t.c().reject(&1, &t.hash(9));
    t.try_challenge(&second, 1, 8).unwrap();
    assert_eq!(flat(t.c().try_reject(&1, &t.hash(9))), Err(CoverError::WrongChallenge));
    assert_eq!(flat(t.c().try_uphold(&1, &t.hash(9))), Err(CoverError::WrongChallenge));
    assert_eq!(t.status(1), Status::Challenged);
}

// ---- limits ------------------------------------------------------------

#[test]
fn promises_never_exceed_the_pool() {
    let mut t = setup(PROMISED - 1);
    assert_eq!(t.try_buy(&t.buyer, 1, 1), Err(CoverError::PoolTooSmall), "the fee may not make up the difference");
    assert_eq!(t.balance(&t.buyer), WALLET);
    t.c().fund(&t.backer, &1);
    t.buy(1);
    let other = t.person();
    assert_eq!(t.try_buy(&other, 2, 2), Err(CoverError::PoolTooSmall));
    assert_eq!(flat(t.c().try_withdraw(&(FEE + 1))), Err(CoverError::PoolTooSmall), "reserved money stays");
    t.c().withdraw(&FEE);
    t.check_money();
}

#[test]
fn caps_per_buyer_and_per_claim() {
    let mut t = setup(900 * USDC);
    let other = t.person();
    for id in 1..=3 {
        t.buy(id);
    }
    assert_eq!(t.try_buy(&t.buyer, 4, 4), Err(CoverError::TooManyCovers));
    assert_eq!(t.try_buy(&other, 5, 1), Err(CoverError::ClaimTaken), "one live cover per exact claim");
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    t.c().uphold(&1, &t.hash(9));
    t.buy(4); // a settled cover frees the buyer's slot
    assert_eq!(t.try_buy(&other, 5, 1), Err(CoverError::ClaimTaken), "never again once shown wrong");
    t.wait(30 * DAY);
    t.c().expire(&2);
    t.try_buy(&other, 6, 2).unwrap(); // expired unharmed, so it may be covered again
    t.check_money();
}

#[test]
fn amounts_and_terms_are_bounded() {
    let t = setup(0);
    for bad in [0, -1, i128::MIN] {
        assert_eq!(flat(t.c().try_fund(&t.backer, &bad)), Err(CoverError::InvalidAmount));
        assert_eq!(flat(t.c().try_withdraw(&bad)), Err(CoverError::InvalidAmount));
    }
    assert_eq!(flat(t.c().try_withdraw(&i128::MAX)), Err(CoverError::PoolTooSmall));

    let good = terms(&t.env, &t.token, &t.signer);
    let bad: [fn(&mut Terms); 8] = [
        |x| x.fee = 0,
        |x| x.cover = -1,
        |x| x.reward = MAX_AMOUNT + 1,
        |x| x.bond = i128::MAX,
        |x| x.cover_secs = 0,
        |x| x.cover_secs = u64::MAX,
        |x| x.judge_secs = u64::MAX,
        |x| x.max_live_per_buyer = 0,
    ];
    for change in bad {
        let mut x = good.clone();
        change(&mut x);
        assert!(std::panic::catch_unwind(AssertUnwindSafe(|| t.env.register(ClaimCover, (x,)))).is_err());
    }
}

#[test]
fn deploys_on_testnet_only() {
    let env = testnet_env();
    let name = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    assert_eq!(env.crypto().sha256(&name).to_array(), TESTNET_ID);
    let x = terms(&env, &Address::generate(&env), &SigningKey::from_bytes(&[1; 32]));
    env.register(ClaimCover, (x.clone(),));
    let public = env.crypto().sha256(&Bytes::from_slice(&env, b"Public Global Stellar Network ; September 2015"));
    env.ledger().with_mut(|l| l.network_id = public.to_array());
    assert!(std::panic::catch_unwind(AssertUnwindSafe(|| env.register(ClaimCover, (x,)))).is_err());
}

// ---- who may do what ---------------------------------------------------

#[test]
fn cover_needs_the_servers_signature_over_exactly_this_purchase() {
    let mut t = setup(900 * USDC);
    let other = t.person();
    let until = START + 600;
    let (claim, wrong) = (t.hash(1), t.hash(2));
    let ok = t.approve(&t.buyer, 1, &claim, until);
    let c = t.c();
    let refused = |r: Call<_>| {
        let r: Call<soroban_sdk::ConversionError> = r;
        assert!(matches!(r, Err(Err(_))), "{r:?}")
    };
    refused(c.try_buy(&other, &1, &claim, &until, &ok));
    refused(c.try_buy(&t.buyer, &2, &claim, &until, &ok));
    refused(c.try_buy(&t.buyer, &1, &wrong, &until, &ok));
    refused(c.try_buy(&t.buyer, &1, &claim, &(until + 1), &ok));
    refused(c.try_buy(&t.buyer, &1, &claim, &until, &BytesN::from_array(&t.env, &[0; 64])));
    // The same signature, on another contract with the same terms.
    let twin = t.env.register(ClaimCover, (t.c().get_terms(),));
    let twin = ClaimCoverClient::new(&t.env, &twin);
    twin.fund(&t.backer, &PROMISED);
    refused(twin.try_buy(&t.buyer, &1, &claim, &until, &ok));

    t.wait(601);
    assert_eq!(flat(c.try_buy(&t.buyer, &1, &claim, &until, &ok)), Err(CoverError::ApprovalExpired));
    assert_eq!(t.balance(&t.buyer), WALLET);
}

/// The same fixed example is in backend/test/coverApproval.test.js. If either
/// side changes what is signed, one of the two fails.
#[test]
fn accepts_a_signature_made_by_the_server() {
    let t = setup(0);
    let at = |s: &str| Address::from_str(&t.env, s);
    let id = at("CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR");
    let buyer = at("GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U");
    t.env.register_at(&id, ClaimCover, (t.c().get_terms(),));
    let sig = [
        0x2b, 0x41, 0xfc, 0x96, 0x8f, 0x8b, 0x99, 0x54, 0xd2, 0x10, 0xc2, 0x84, 0x27, 0x5e, 0xf6, 0x8d, 0x2a, 0x83,
        0xe1, 0x97, 0x9c, 0x29, 0xd7, 0x50, 0x8c, 0x58, 0x67, 0x0c, 0xf6, 0xeb, 0x27, 0xf9, 0x6c, 0xbb, 0xdf, 0x1f,
        0x41, 0x95, 0xd4, 0x01, 0x3d, 0x4d, 0x40, 0x02, 0x95, 0xb6, 0x12, 0x53, 0x23, 0x0f, 0x98, 0x45, 0xcc, 0x7e,
        0x6a, 0x5e, 0x01, 0x58, 0x20, 0x30, 0xda, 0xa7, 0x25, 0x08,
    ];
    t.env.as_contract(&id, || {
        let msg = ClaimCover::approval_message(&t.env, &buyer, u64::MAX, &t.hash(0xab), 1_800_000_000);
        let approver = ClaimCover::get_terms(t.env.clone()).approver;
        t.env.crypto().ed25519_verify(&approver, &msg, &BytesN::from_array(&t.env, &sig));
    });
}

#[test]
fn only_the_judge_judges_and_only_the_backer_withdraws() {
    let t = setup(200 * USDC);
    t.buy(1);
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    let c = t.c();
    let judged = (1u64, t.hash(9)).into_val(&t.env);
    for who in [&t.buyer, &t.hunter, &t.backer] {
        for fn_name in ["uphold", "reject"] {
            let invoke = MockAuthInvoke { contract: &t.id, fn_name, args: soroban_sdk::Vec::clone(&judged), sub_invokes: &[] };
            t.env.mock_auths(&[MockAuth { address: who, invoke: &invoke }]);
            let r = if fn_name == "uphold" { c.try_uphold(&1, &t.hash(9)) } else { c.try_reject(&1, &t.hash(9)) };
            assert!(r.is_err());
        }
    }
    for who in [&t.judge, &t.buyer, &t.hunter] {
        let invoke = MockAuthInvoke { contract: &t.id, fn_name: "withdraw", args: (1i128,).into_val(&t.env), sub_invokes: &[] };
        t.env.mock_auths(&[MockAuth { address: who, invoke: &invoke }]);
        assert!(c.try_withdraw(&1).is_err());
    }
    // With the right signature alone, both go through.
    let invoke = MockAuthInvoke { contract: &t.id, fn_name: "uphold", args: judged, sub_invokes: &[] };
    t.env.mock_auths(&[MockAuth { address: &t.judge, invoke: &invoke }]);
    c.uphold(&1, &t.hash(9));
    let invoke = MockAuthInvoke { contract: &t.id, fn_name: "withdraw", args: (1i128,).into_val(&t.env), sub_invokes: &[] };
    t.env.mock_auths(&[MockAuth { address: &t.backer, invoke: &invoke }]);
    c.withdraw(&1);
}

#[test]
fn nobody_is_charged_without_signing() {
    let t = setup(200 * USDC);
    let (claim, until) = (t.hash(1), START + 600);
    let ok = t.approve(&t.buyer, 1, &claim, until);
    t.env.set_auths(&[]);
    assert!(t.c().try_buy(&t.buyer, &1, &claim, &until, &ok).is_err());
    assert!(t.c().try_fund(&t.backer, &1).is_err());
    t.env.mock_all_auths();
    t.buy(1);
    t.env.set_auths(&[]);
    assert!(t.c().try_challenge(&t.hunter, &1, &t.hash(9)).is_err());
    t.env.mock_all_auths();
    t.check_money();
}

#[test]
fn a_buyer_cannot_hunt_their_own_cover() {
    let t = setup(200 * USDC);
    t.buy(1);
    assert_eq!(t.try_challenge(&t.buyer, 1, 9), Err(CoverError::SamePerson));
}

// ---- failures while money moves ------------------------------------------

#[test]
fn someone_who_cannot_pay_changes_nothing() {
    let t = setup(200 * USDC);
    let broke = Address::generate(&t.env);
    let (claim, until) = (t.hash(1), START + 600);
    let ok = t.approve(&broke, 1, &claim, until);
    assert!(t.c().try_buy(&broke, &1, &claim, &until, &ok).is_err());
    assert_eq!(flat(t.c().try_get_cover(&1).map(|r| r.map(|_| ()))), Err(CoverError::CoverNotFound));
    t.buy(1);
    assert!(t.c().try_challenge(&broke, &1, &t.hash(9)).is_err());
    assert_eq!(t.status(1), Status::Active);
    t.check_money();
}

#[test]
fn an_account_that_cannot_receive_does_not_block_the_other_and_is_paid_later() {
    let t = setup(200 * USDC);
    let freeze = |who: &Address, ok: bool| token::StellarAssetClient::new(&t.env, &t.token).set_authorized(who, &ok);
    t.buy(1);
    t.try_challenge(&t.hunter, 1, 9).unwrap();
    freeze(&t.buyer, false);
    t.c().uphold(&1, &t.hash(9));
    freeze(&t.buyer, true);
    assert_eq!(t.balance(&t.hunter), WALLET + REWARD);
    assert_eq!(t.balance(&t.buyer), WALLET - FEE);
    assert_eq!((t.c().get_owed(&t.buyer), t.c().get_pool().owed), (COVER, COVER));
    t.check_money();
    assert_eq!(flat(t.c().try_withdraw(&(t.c().get_pool().free + 1))), Err(CoverError::PoolTooSmall));
    t.env.set_auths(&[]);
    t.c().collect(&t.buyer);
    assert_eq!(t.balance(&t.buyer), WALLET - FEE + COVER);
    assert_eq!(t.c().try_collect(&t.buyer).unwrap_err().unwrap(), CoverError::NothingOwed);
    t.check_money();
}

/// 1,800 random steps, valid or not: the books always balance.
#[test]
fn money_is_conserved_over_random_histories() {
    let mut done = [0u32; 8]; // successes per kind of step
    for seed in 1..=6u64 {
        let mut t = setup(900 * USDC);
        t.env.cost_estimate().budget().reset_unlimited();
        for _ in 0..3 {
            t.person();
        }
        let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut next = |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % n
        };
        let mut id = 0u64;
        for _ in 0..300 {
            let who = t.people[1 + next(5) as usize].clone();
            let cover = id.saturating_sub(next(4)).max(1);
            let evidence = t.c().try_get_cover(&cover).ok().and_then(|c| c.unwrap().challenge.first()).map(|c| c.evidence).unwrap_or(t.hash(0));
            let kind = next(8);
            let r = match kind {
                0 | 1 => {
                    let r = t.try_buy(&who, id + 1, next(40) as u8);
                    id += r.is_ok() as u64;
                    r
                }
                2 | 3 => t.try_challenge(&who, cover, next(200) as u8),
                4 => flat(t.c().try_uphold(&cover, &evidence)),
                5 => flat(t.c().try_reject(&cover, &evidence)),
                6 => flat(t.c().try_close_unjudged(&cover)),
                _ => flat(t.c().try_expire(&cover)),
            };
            done[kind as usize] += r.is_ok() as u32;
            t.wait(next(3 * DAY));
            t.check_money();
            let live = (1..=id).filter_map(|i| t.c().try_get_cover(&i).ok()).map(|c| c.unwrap().status);
            let live = live.filter(|s| matches!(s, Status::Active | Status::Challenged)).count() as i128;
            assert_eq!(t.c().get_pool().reserved, live * PROMISED);
        }
    }
    assert!(done.iter().all(|n| *n >= 5), "every kind of step must really happen: {done:?}");
}
