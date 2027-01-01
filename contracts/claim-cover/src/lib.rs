#![no_std]
//! Cover on one checked citation, paid from a pool that always holds the full
//! amount promised. See docs/backed-claims.md for what is promised, who judges
//! and what a stolen judging key could do.
//!
//! Money in this contract is always exactly free + reserved + bonds + owed.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, xdr::ToXdr, Address, Bytes, BytesN,
    Env, Symbol, Vec,
};

/// SHA-256 of "Test SDF Network ; September 2015". Deploying anywhere else
/// fails: this contract is for test money.
const TESTNET_ID: [u8; 32] = [
    0xce, 0xe0, 0x30, 0x2d, 0x59, 0x84, 0x4d, 0x32, 0xbd, 0xca, 0x91, 0x5c, 0x82, 0x03, 0xdd, 0x44, 0xb3, 0x3f, 0xbb,
    0x7e, 0xdc, 0x19, 0x05, 0x1e, 0xa3, 0x7a, 0xbe, 0xdf, 0x28, 0xec, 0xd4, 0x72,
];
const APPROVAL_DOMAIN: &str = "arbiter_cover_v1";
/// Keeps sums far away from i128's limit. 1 million USDC at 7 decimals.
const MAX_AMOUNT: i128 = 10_000_000_000_000;
const MAX_PERIOD_SECS: u64 = 366 * 24 * 60 * 60;

/// About 58 days of ledgers: longer than a cover plus a full judging window.
/// An entry that outlives this is archived, not lost, and can be restored.
const TTL_THRESHOLD: u32 = 900_000;
const TTL_EXTEND_TO: u32 = 1_000_000;

/// Fixed at deployment. There is no function that changes any of it.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    /// Decides challenges. Cannot choose who is paid or how much.
    pub judge: Address,
    /// Owns the pool's free money. The only address that can take it out.
    pub backer: Address,
    /// The server key that signs "our check backed this exact claim".
    pub approver: BytesN<32>,
    pub token: Address,
    pub fee: i128,
    pub cover: i128,
    pub reward: i128,
    pub bond: i128,
    pub cover_secs: u64,
    pub judge_secs: u64,
    pub max_live_per_buyer: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Pool {
    pub free: i128,
    /// Promised to live covers: cover + reward each.
    pub reserved: i128,
    pub bonds: i128,
    /// Decided payments the recipient's account could not receive.
    pub owed: i128,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Active,
    Challenged,
    Upheld,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Challenge {
    pub hunter: Address,
    /// Hash of what the hunter told the judge.
    pub evidence: BytesN<32>,
    pub opened_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cover {
    pub buyer: Address,
    pub claim: BytesN<32>,
    pub expires_at: u64,
    pub status: Status,
    /// None, or one: the open challenge or the one that was upheld. (The SDK
    /// cannot store an Option of a struct.)
    pub challenge: Vec<Challenge>,
}

#[contracttype]
pub enum DataKey {
    Terms,
    Pool,
    Cover(u64),
    /// The cover a claim is tied up in. Kept for good once upheld, so a claim
    /// known to be wrong can never be covered again.
    Claim(BytesN<32>),
    LiveCount(Address),
    Owed(Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum CoverError {
    NotTestnet = 1,
    InvalidTerms = 2,
    InvalidAmount = 3,
    PoolTooSmall = 4,
    CoverNotFound = 5,
    CoverExists = 6,
    ClaimTaken = 7,
    TooManyCovers = 8,
    ApprovalExpired = 9,
    NotActive = 10,
    NotChallenged = 11,
    CoverEnded = 12,
    StillRunning = 13,
    SamePerson = 14,
    WrongChallenge = 15,
    JudgeStillHasTime = 16,
    NothingOwed = 17,
    JudgeTooLate = 18,
}

#[contract]
pub struct ClaimCover;

#[contractimpl]
impl ClaimCover {
    /// Runs inside the deployment itself, so nobody can get in first.
    pub fn __constructor(env: Env, terms: Terms) {
        if env.ledger().network_id().to_array() != TESTNET_ID {
            panic_with_error!(&env, CoverError::NotTestnet);
        }
        let amount_ok = |a: i128| a > 0 && a <= MAX_AMOUNT;
        let period_ok = |s: u64| s > 0 && s <= MAX_PERIOD_SECS;
        if ![terms.fee, terms.cover, terms.reward, terms.bond].into_iter().all(amount_ok)
            || !period_ok(terms.cover_secs)
            || !period_ok(terms.judge_secs)
            || terms.max_live_per_buyer == 0
        {
            panic_with_error!(&env, CoverError::InvalidTerms);
        }
        env.storage().instance().set(&DataKey::Terms, &terms);
        env.storage().instance().set(&DataKey::Pool, &Pool::default());
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Adds to the pool. The money becomes the backer's.
    pub fn fund(env: Env, from: Address, amount: i128) -> Result<(), CoverError> {
        from.require_auth();
        if amount <= 0 {
            return Err(CoverError::InvalidAmount);
        }
        Self::take(&env, &from, amount);
        Self::change_pool(&env, |p| p.free += amount);
        Ok(())
    }

    /// The backer takes back money that is not promised to anyone.
    pub fn withdraw(env: Env, amount: i128) -> Result<(), CoverError> {
        let terms = Self::get_terms(env.clone());
        terms.backer.require_auth();
        if amount <= 0 {
            return Err(CoverError::InvalidAmount);
        }
        if amount > Self::get_pool(env.clone()).free {
            return Err(CoverError::PoolTooSmall);
        }
        Self::change_pool(&env, |p| p.free -= amount);
        token::Client::new(&env, &terms.token).transfer(&env.current_contract_address(), &terms.backer, &amount);
        Ok(())
    }

    /// The buyer pays the fee and the full payout is set aside, or nothing
    /// happens. `approval` is the server's signature over exactly these
    /// arguments: without it, anyone could cover a claim they know is wrong.
    pub fn buy(
        env: Env,
        buyer: Address,
        cover_id: u64,
        claim: BytesN<32>,
        valid_until: u64,
        approval: BytesN<64>,
    ) -> Result<(), CoverError> {
        buyer.require_auth();
        let terms = Self::get_terms(env.clone());
        let now = env.ledger().timestamp();
        if now > valid_until {
            return Err(CoverError::ApprovalExpired);
        }
        let store = env.storage().persistent();
        let key = DataKey::Cover(cover_id);
        if store.has(&key) {
            return Err(CoverError::CoverExists);
        }
        let claim_key = DataKey::Claim(claim.clone());
        if store.has(&claim_key) {
            return Err(CoverError::ClaimTaken);
        }
        let count_key = DataKey::LiveCount(buyer.clone());
        let live: u32 = store.get(&count_key).unwrap_or(0);
        if live >= terms.max_live_per_buyer {
            return Err(CoverError::TooManyCovers);
        }
        let promised = terms.cover + terms.reward;
        // Before the fee: a cover may not pay for its own reserve.
        if Self::get_pool(env.clone()).free < promised {
            return Err(CoverError::PoolTooSmall);
        }
        let message = Self::approval_message(&env, &buyer, cover_id, &claim, valid_until);
        env.crypto().ed25519_verify(&terms.approver, &message, &approval); // traps if wrong

        Self::take(&env, &buyer, terms.fee);
        Self::change_pool(&env, |p| {
            p.free += terms.fee - promised;
            p.reserved += promised;
        });
        Self::put(&env, &claim_key, &cover_id);
        Self::put(&env, &count_key, &(live + 1));
        let cover = Cover { buyer, claim, expires_at: now + terms.cover_secs, status: Status::Active, challenge: Vec::new(&env) };
        Self::put(&env, &key, &cover);
        Ok(())
    }

    /// A hunter says the claim is wrong and posts a bond. One at a time.
    pub fn challenge(env: Env, hunter: Address, cover_id: u64, evidence: BytesN<32>) -> Result<(), CoverError> {
        hunter.require_auth();
        let mut cover = Self::get_cover(env.clone(), cover_id)?;
        let now = env.ledger().timestamp();
        if cover.status != Status::Active {
            return Err(CoverError::NotActive);
        }
        if now >= cover.expires_at {
            return Err(CoverError::CoverEnded);
        }
        // Stops only the laziest self-dealing: addresses are free.
        if hunter == cover.buyer {
            return Err(CoverError::SamePerson);
        }
        let terms = Self::get_terms(env.clone());
        Self::take(&env, &hunter, terms.bond);
        Self::change_pool(&env, |p| p.bonds += terms.bond);
        cover.status = Status::Challenged;
        cover.challenge = Vec::from_array(&env, [Challenge { hunter, evidence, opened_at: now }]);
        Self::put(&env, &DataKey::Cover(cover_id), &cover);
        Ok(())
    }

    /// Judge only: the claim is wrong. Pays the recorded buyer and hunter the
    /// fixed amounts. `evidence` names the challenge being judged, so a slow or
    /// repeated decision can never land on a different one.
    pub fn uphold(env: Env, cover_id: u64, evidence: BytesN<32>) -> Result<(), CoverError> {
        let terms = Self::get_terms(env.clone());
        terms.judge.require_auth();
        let (mut cover, challenge) = Self::open_challenge(&env, cover_id)?;
        if challenge.evidence != evidence {
            return Err(CoverError::WrongChallenge);
        }
        // State first, transfers last.
        cover.status = Status::Upheld;
        Self::put(&env, &DataKey::Cover(cover_id), &cover);
        Self::release_buyer_slot(&env, &cover.buyer);
        Self::change_pool(&env, |p| {
            p.reserved -= terms.cover + terms.reward;
            p.bonds -= terms.bond;
        });
        Self::pay(&env, &terms.token, &cover.buyer, terms.cover);
        Self::pay(&env, &terms.token, &challenge.hunter, terms.reward + terms.bond);
        Ok(())
    }

    /// Judge only: the challenge did not show the claim is wrong. The bond goes
    /// to the pool and the cover continues. Refused once the judging time is up:
    /// from then on the hunter is owed the bond back. (A late `uphold` is fine,
    /// it only helps the hunter.)
    pub fn reject(env: Env, cover_id: u64, evidence: BytesN<32>) -> Result<(), CoverError> {
        let terms = Self::get_terms(env.clone());
        terms.judge.require_auth();
        let (cover, challenge) = Self::open_challenge(&env, cover_id)?;
        if challenge.evidence != evidence {
            return Err(CoverError::WrongChallenge);
        }
        if env.ledger().timestamp() >= challenge.opened_at + terms.judge_secs {
            return Err(CoverError::JudgeTooLate);
        }
        Self::resume(&env, cover_id, cover, &challenge);
        Self::change_pool(&env, |p| {
            p.bonds -= terms.bond;
            p.free += terms.bond;
        });
        Ok(())
    }

    /// Anyone, once the judge has let the time run out: the hunter gets the
    /// bond back and the cover continues with the time it had left.
    pub fn close_unjudged(env: Env, cover_id: u64) -> Result<(), CoverError> {
        let terms = Self::get_terms(env.clone());
        let (cover, challenge) = Self::open_challenge(&env, cover_id)?;
        if env.ledger().timestamp() < challenge.opened_at + terms.judge_secs {
            return Err(CoverError::JudgeStillHasTime);
        }
        Self::resume(&env, cover_id, cover, &challenge);
        Self::change_pool(&env, |p| p.bonds -= terms.bond);
        Self::pay(&env, &terms.token, &challenge.hunter, terms.bond);
        Ok(())
    }

    /// Anyone, once the cover has run its course: frees the reserve.
    pub fn expire(env: Env, cover_id: u64) -> Result<(), CoverError> {
        let mut cover = Self::get_cover(env.clone(), cover_id)?;
        if cover.status != Status::Active {
            return Err(CoverError::NotActive);
        }
        if env.ledger().timestamp() < cover.expires_at {
            return Err(CoverError::StillRunning);
        }
        let terms = Self::get_terms(env.clone());
        cover.status = Status::Expired;
        Self::put(&env, &DataKey::Cover(cover_id), &cover);
        env.storage().persistent().remove(&DataKey::Claim(cover.claim.clone()));
        Self::release_buyer_slot(&env, &cover.buyer);
        Self::change_pool(&env, |p| {
            p.reserved -= terms.cover + terms.reward;
            p.free += terms.cover + terms.reward;
        });
        Ok(())
    }

    /// Anyone: sends `who` a decided payment their account could not receive
    /// at the time.
    pub fn collect(env: Env, who: Address) -> Result<i128, CoverError> {
        let key = DataKey::Owed(who.clone());
        let amount = Self::get_owed(env.clone(), who.clone());
        if amount <= 0 {
            return Err(CoverError::NothingOwed);
        }
        env.storage().persistent().remove(&key);
        Self::change_pool(&env, |p| p.owed -= amount);
        let token = Self::get_terms(env.clone()).token;
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &who, &amount);
        Ok(amount)
    }

    pub fn get_cover(env: Env, cover_id: u64) -> Result<Cover, CoverError> {
        env.storage().persistent().get(&DataKey::Cover(cover_id)).ok_or(CoverError::CoverNotFound)
    }

    pub fn get_terms(env: Env) -> Terms {
        env.storage().instance().get(&DataKey::Terms).unwrap()
    }

    pub fn get_pool(env: Env) -> Pool {
        env.storage().instance().get(&DataKey::Pool).unwrap()
    }

    pub fn get_owed(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&DataKey::Owed(who)).unwrap_or(0)
    }

    /// What the server signs. Names the network and this contract, so an
    /// approval is worth nothing anywhere else.
    fn approval_message(env: &Env, buyer: &Address, cover_id: u64, claim: &BytesN<32>, valid_until: u64) -> Bytes {
        (
            Symbol::new(env, APPROVAL_DOMAIN),
            env.ledger().network_id(),
            env.current_contract_address(),
            buyer.clone(),
            cover_id,
            claim.clone(),
            valid_until,
        )
            .to_xdr(env)
    }

    fn open_challenge(env: &Env, cover_id: u64) -> Result<(Cover, Challenge), CoverError> {
        let cover = Self::get_cover(env.clone(), cover_id)?;
        match (cover.status, cover.challenge.first()) {
            (Status::Challenged, Some(challenge)) => Ok((cover, challenge)),
            _ => Err(CoverError::NotChallenged),
        }
    }

    /// Back to Active, giving back the time the challenge took.
    fn resume(env: &Env, cover_id: u64, mut cover: Cover, challenge: &Challenge) {
        cover.expires_at += env.ledger().timestamp() - challenge.opened_at;
        cover.status = Status::Active;
        cover.challenge = Vec::new(env);
        Self::put(env, &DataKey::Cover(cover_id), &cover);
    }

    fn release_buyer_slot(env: &Env, buyer: &Address) {
        let key = DataKey::LiveCount(buyer.clone());
        let live: u32 = env.storage().persistent().get(&key).unwrap_or(0);
        Self::put(env, &key, &live.saturating_sub(1));
    }

    fn take(env: &Env, from: &Address, amount: i128) {
        let token = Self::get_terms(env.clone()).token;
        token::Client::new(env, &token).transfer(from, env.current_contract_address(), &amount);
    }

    /// Pays, or records the debt if the account cannot receive. Otherwise a
    /// buyer who closed their account could block the hunter's reward.
    fn pay(env: &Env, token: &Address, to: &Address, amount: i128) {
        let sent = token::Client::new(env, token).try_transfer(&env.current_contract_address(), to, &amount);
        if matches!(sent, Ok(Ok(()))) {
            return;
        }
        let owed = Self::get_owed(env.clone(), to.clone()) + amount;
        Self::put(env, &DataKey::Owed(to.clone()), &owed);
        Self::change_pool(env, |p| p.owed += amount);
    }

    fn change_pool(env: &Env, change: impl FnOnce(&mut Pool)) {
        let mut pool = Self::get_pool(env.clone());
        change(&mut pool);
        env.storage().instance().set(&DataKey::Pool, &pool);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
        env.storage().persistent().set(key, value);
        env.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

#[cfg(test)]
mod test;
