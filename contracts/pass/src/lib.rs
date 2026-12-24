//! A club pass, paid one period at a time from an allowance.
//!
//! An allowance is a promise that a wallet gives inside the money's own
//! contract: "this address may take up to so much from me, until this ledger".
//! A member gives this contract an allowance for a few fees and pays the first
//! one, all with one signature. Each later fee is taken when somebody calls
//! `collect` after the paid time has ended. The member can end the pass at any
//! time, which sets the allowance to 0.
//!
//! Who can move what:
//!  - a fee goes from a member to the club's wallet, never anywhere else, and
//!    never through this contract, which holds no money;
//!  - a fee is taken only when that member has no paid time left, so there are
//!    never two fees in one period;
//!  - one `join` leads to at most `periods` fees, however large the allowance is;
//!  - the club's wallet has no call of its own.
//!
//! An allowance names one contract. The same club published again is another
//! contract that asks for its own allowance, and the first one keeps what its
//! members allowed until they end it there or its last ledger passes.
//!
//! A contract never acts alone: after the first fee, none moves without a call to `collect`.
//!
//! Amounts are whole numbers of the test money's smallest unit (10,000,000 of
//! them make one test XLM). Times are the network's own clock, in seconds. An
//! allowance ends at a ledger, not at a time: one closes about every five seconds.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env, IntoVal, String, Val, Vec,
};

#[cfg(test)]
mod test;

/// One day of ledgers, at five seconds each.
const DAY: u32 = 17_280;
const DAY_IN_SECONDS: u64 = 24 * 60 * 60;

/// The highest fee: 1,000 test XLM. The lowest is the smallest unit.
pub const HIGHEST_FEE: i128 = 1_000 * 10_000_000;
/// The longest period, in days.
pub const MOST_PERIOD_DAYS: u32 = 31;
/// The most periods one `join` agrees to, the first one included.
pub const MOST_PERIODS: u32 = 5;
/// The longest pass name, in bytes.
pub const MOST_NAME_BYTES: u32 = 40;
/// The most members one reading answers.
pub const MOST_LISTED: u32 = 20;
/// The allowance outlives the agreed periods by this many ledgers, for a fee that is collected late.
/// The longest one is 5 periods of 31 days and these 7 days: 162 days, inside the network's 180.
const SPARE: u32 = 7 * DAY;

/// The life the constructor gives the contract, which the publish pays once.
const PUBLISH_KEEP: u32 = 14 * DAY;
/// A call tops the contract up only when this much or less is left...
const CONTRACT_TOP_UP_BELOW: u32 = 6 * DAY;
/// ...and then to this, so no call pays for more than a week of its life.
const CONTRACT_KEEP: u32 = 7 * DAY;
/// The same for a record a call writes: at 29 days left or less, back to 30.
const RECORD_TOP_UP_BELOW: u32 = 29 * DAY;
const RECORD_KEEP: u32 = 30 * DAY;

/// The list of the members keeps their wallets in pages of this many.
const WALLETS_ON_PAGE: u32 = 20;
/// The network's empty account, for a place that no member has yet. No other address is longer, so a page never grows.
const NOBODY: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/// Every refusal this contract makes, numbered from 900. The test money's own
/// refusals (1 to 15) also reach the caller: 9 is an allowance that is too
/// small or over, 10 is a wallet without enough test XLM.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The constructor's fee was not above zero, or above `HIGHEST_FEE`.
    FeeOutOfRange = 900,
    /// The constructor's period was not 1 to `MOST_PERIOD_DAYS` days.
    PeriodOutOfRange = 901,
    /// The constructor's pass name was empty or longer than `MOST_NAME_BYTES`.
    PassNameOutOfRange = 902,
    /// A member agrees to 1 to `MOST_PERIODS` periods.
    PeriodsOutOfRange = 903,
    /// The club's own wallet cannot join: it would pay itself.
    OwnerCannotJoin = 904,
    /// This wallet has paid time left, so no new fee may be taken.
    PassStillValid = 905,
    /// The last ledger the member signed for is not the one `join_until` answers now, give or take a day.
    UntilOutOfDate = 906,
    /// This wallet has never joined.
    NeverJoined = 907,
    /// The paid time has not ended, so the next fee is not due.
    FeeNotDue = 908,
    /// Every agreed fee was taken, or the member ended the pass.
    NoPeriodsLeft = 909,
}

/// The pass, as a page reads it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Overview {
    /// The club's wallet: every fee goes to it.
    pub owner: Address,
    /// The test money's contract, which keeps every allowance.
    pub money_contract: Address,
    pub pass_name: String,
    /// The price of one period.
    pub fee: i128,
    pub period_days: u32,
    /// How many wallets have ever joined; the newest member's number.
    pub member_count: u32,
    /// The network's ledger and time at this reading: a page turns a ledger into a date with them.
    pub ledger: u32,
    pub now: u64,
}

/// One member's pass, as a page reads it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub member: Address,
    /// The member's number: the first wallet that joined is 1.
    pub number: u32,
    /// How many periods the last `join` agreed to.
    pub periods: u32,
    /// How many of them were paid.
    pub fees_taken: u32,
    /// How many fees may still be taken: 0 once the member ended the pass.
    pub periods_left: u32,
    /// The second the paid time ends.
    pub paid_until: u64,
    /// Whether the pass is valid now.
    pub running: bool,
    /// The last ledger in which the allowance can be used.
    pub until_ledger: u32,
    /// The most this contract can still take, by the money's own record of the allowance.
    pub may_take: i128,
}

/// The values the contract was published with.
#[contracttype]
#[derive(Clone)]
struct Rules {
    owner: Address,
    money_contract: Address,
    pass_name: String,
    fee: i128,
    period_days: u32,
}

/// One member's record.
#[contracttype]
#[derive(Clone)]
struct Pass {
    number: u32,
    periods: u32,
    fees_taken: u32,
    periods_left: u32,
    paid_until: u64,
    until_ledger: u32,
}

// Each key carries the app's own word, so none is one of OpenZeppelin's.
#[contracttype]
#[derive(Clone)]
enum DataKey {
    PassRules,
    /// How many wallets have ever joined.
    PassMembers,
    /// A member's record, by wallet.
    PassOf(Address),
    /// The wallets of `WALLETS_ON_PAGE` members, by number. The first page is 0.
    PassPage(u32),
}

/// A member allowed the contract to take `periods` fees until `until_ledger`. The first fee's `FeeTaken` follows.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Joined {
    #[topic]
    pub member: Address,
    pub periods: u32,
    pub until_ledger: u32,
}

/// One fee went from the member to the club, and pays until `paid_until`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeTaken {
    #[topic]
    pub member: Address,
    pub fee: i128,
    pub paid_until: u64,
    pub periods_left: u32,
}

/// The member ended the pass: no fee can be taken after this.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Left {
    #[topic]
    pub member: Address,
    pub paid_until: u64,
}

#[contract]
pub struct MonthlyPass;

#[contractimpl]
impl MonthlyPass {
    /// Runs once, when the contract is published: checks and stores its values, and keeps it alive two weeks.
    pub fn __constructor(
        e: &Env,
        owner: Address,
        money_contract: Address,
        pass_name: String,
        fee: i128,
        period_days: u32,
    ) {
        if fee <= 0 || fee > HIGHEST_FEE {
            panic_with_error!(e, Error::FeeOutOfRange);
        }
        if period_days == 0 || period_days > MOST_PERIOD_DAYS {
            panic_with_error!(e, Error::PeriodOutOfRange);
        }
        if pass_name.is_empty() || pass_name.len() > MOST_NAME_BYTES {
            panic_with_error!(e, Error::PassNameOutOfRange);
        }
        let rules = Rules {
            owner,
            money_contract,
            pass_name,
            fee,
            period_days,
        };
        e.storage().instance().set(&DataKey::PassRules, &rules);
        e.storage()
            .instance()
            .extend_ttl(PUBLISH_KEEP, PUBLISH_KEEP);
    }

    /// Anyone: the last ledger to name in a `join` of `periods` periods made now.
    pub fn join_until(e: &Env, periods: u32) -> Result<u32, Error> {
        if periods == 0 || periods > MOST_PERIODS {
            return Err(Error::PeriodsOutOfRange);
        }
        Ok(e.ledger().sequence() + periods * rules(e).period_days * DAY + SPARE)
    }

    /// The member only, signing this call: allows `periods` fees until `until_ledger`, and pays the first one to the club now.
    ///
    /// The one signature covers the money's `approve` too, with its exact
    /// ledger. So the member names the ledger that `join_until` answered: one
    /// worked out here would be another by the time the signed call arrives.
    pub fn join(e: &Env, member: Address, periods: u32, until_ledger: u32) -> Result<(), Error> {
        member.require_auth();
        let rules = rules(e);
        if member == rules.owner {
            return Err(Error::OwnerCannotJoin);
        }
        if until_ledger.abs_diff(Self::join_until(e, periods)?) > DAY {
            return Err(Error::UntilOutOfDate);
        }
        let number = match pass_of(e, &member) {
            Some(before) if is_running(e, &before) => return Err(Error::PassStillValid),
            Some(before) => before.number,
            None => add_member(e, &member),
        };
        let mut pass = Pass {
            number,
            periods,
            fees_taken: 0,
            periods_left: periods,
            paid_until: 0,
            until_ledger,
        };
        start_period(e, &rules, &member, &mut pass);

        // The record is written; now the money.
        let this_contract = e.current_contract_address();
        let in_all = rules.fee * i128::from(periods);
        TokenClient::new(e, &rules.money_contract).approve(
            &member,
            &this_contract,
            &in_all,
            &until_ledger,
        );
        Joined {
            member: member.clone(),
            periods,
            until_ledger,
        }
        .publish(e);
        take_fee(e, &rules, member, &pass);
        keep_contract_alive(e);
        Ok(())
    }

    /// Anyone: takes one fee from `member` to the club, once the paid time has ended and while agreed periods are left.
    /// The new period starts now, so a member never pays for days without a pass.
    pub fn collect(e: &Env, member: Address) -> Result<(), Error> {
        let mut pass = pass_of(e, &member).ok_or(Error::NeverJoined)?;
        if pass.periods_left == 0 {
            return Err(Error::NoPeriodsLeft);
        }
        if is_running(e, &pass) {
            return Err(Error::FeeNotDue);
        }
        let rules = rules(e);
        start_period(e, &rules, &member, &mut pass);
        take_fee(e, &rules, member, &pass);
        keep_contract_alive(e);
        Ok(())
    }

    /// The member only, signing this call: ends the pass, so no fee can be taken again. The paid time stays valid to its end.
    pub fn leave(e: &Env, member: Address) -> Result<(), Error> {
        member.require_auth();
        let mut pass = pass_of(e, &member).ok_or(Error::NeverJoined)?;
        if pass.periods_left == 0 {
            return Err(Error::NoPeriodsLeft);
        }
        pass.periods_left = 0;
        keep_pass(e, &member, &pass);
        // An allowance of 0 needs no end, so naming no ledger (0) is the same in the trial run and in the real one.
        TokenClient::new(e, &rules(e).money_contract).approve(
            &member,
            &e.current_contract_address(),
            &0,
            &0,
        );
        Left {
            member,
            paid_until: pass.paid_until,
        }
        .publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// Anyone: the pass's rules, how many wallets have joined, and the network's clock.
    pub fn overview(e: &Env) -> Overview {
        let Rules {
            owner,
            money_contract,
            pass_name,
            fee,
            period_days,
        } = rules(e);
        Overview {
            owner,
            money_contract,
            pass_name,
            fee,
            period_days,
            member_count: member_count(e),
            ledger: e.ledger().sequence(),
            now: e.ledger().timestamp(),
        }
    }

    /// Anyone: one wallet's pass, or nothing for a wallet that has never joined.
    pub fn status(e: &Env, member: Address) -> Option<Status> {
        let pass = pass_of(e, &member)?;
        Some(status_of(e, &rules(e), member, pass))
    }

    /// Anyone: the members numbered below `before`, newest first; 0 starts from the newest. At most `most`, and never more than `MOST_LISTED`.
    pub fn members(e: &Env, before: u32, most: u32) -> Vec<Status> {
        let rules = rules(e);
        let count = member_count(e);
        let newest = if before == 0 {
            count
        } else {
            count.min(before - 1)
        };
        let mut listed = Vec::new(e);
        for number in (1..=newest).rev().take(most.min(MOST_LISTED) as usize) {
            let member = member_at(e, number);
            let pass = pass_of(e, &member).unwrap();
            listed.push_back(status_of(e, &rules, member, pass));
        }
        listed
    }

    /// Anyone: whether `wallet` has a valid pass now, for a door or another contract.
    pub fn is_member(e: &Env, wallet: Address) -> bool {
        pass_of(e, &wallet).is_some_and(|pass| is_running(e, &pass))
    }
}

fn rules(e: &Env) -> Rules {
    e.storage().instance().get(&DataKey::PassRules).unwrap()
}

fn member_count(e: &Env) -> u32 {
    e.storage()
        .instance()
        .get(&DataKey::PassMembers)
        .unwrap_or(0)
}

fn pass_of(e: &Env, member: &Address) -> Option<Pass> {
    e.storage()
        .persistent()
        .get(&DataKey::PassOf(member.clone()))
}

fn is_running(e: &Env, pass: &Pass) -> bool {
    e.ledger().timestamp() < pass.paid_until
}

// ---- The list of the members: pages of wallets, each page of one length from its first member on ----
//
// The network lets a change write only the records that its trial run named, and
// no more bytes than the trial run wrote. While a person reads their wallet's
// window after the trial run, others join too, and each moves the count of
// members. With a record for each number, any one of them would stop this
// person's join. On one page there is room for all of them.
//
// When the page gets full in just that time, the join needs the next page, which
// its trial run did not name: with one other join that is 1 time in 20. The
// network then turns the join down whole, with no number, and a second press works.

/// The page of the member with this number, and the place on it.
fn spot(number: u32) -> (DataKey, u32) {
    let before = number - 1;
    (
        DataKey::PassPage(before / WALLETS_ON_PAGE),
        before % WALLETS_ON_PAGE,
    )
}

/// Gives a new member the next number, which stays the wallet's own.
fn add_member(e: &Env, member: &Address) -> u32 {
    let number = member_count(e) + 1;
    e.storage().instance().set(&DataKey::PassMembers, &number);
    let (key, place) = spot(number);
    let page = e.storage().persistent().get(&key);
    let mut page: Vec<Address> = page.unwrap_or_else(|| empty_page(e));
    page.set(place, member.clone());
    keep_record(e, &key, &page);
    number
}

fn empty_page(e: &Env) -> Vec<Address> {
    let nobody = Address::from_str(e, NOBODY);
    let mut page = Vec::new(e);
    for _ in 0..WALLETS_ON_PAGE {
        page.push_back(nobody.clone());
    }
    page
}

/// The wallet of the member with this number, which has to be one of 1 to `member_count`.
fn member_at(e: &Env, number: u32) -> Address {
    let (key, place) = spot(number);
    let page: Vec<Address> = e.storage().persistent().get(&key).unwrap();
    page.get_unchecked(place)
}

/// Uses one agreed period, from now, and writes the record: always before its fee moves.
fn start_period(e: &Env, rules: &Rules, member: &Address, pass: &mut Pass) {
    pass.periods_left -= 1;
    pass.fees_taken += 1;
    pass.paid_until = e.ledger().timestamp() + u64::from(rules.period_days) * DAY_IN_SECONDS;
    keep_pass(e, member, pass);
}

/// Moves one fee from the member straight to the club, out of the allowance.
fn take_fee(e: &Env, rules: &Rules, member: Address, pass: &Pass) {
    TokenClient::new(e, &rules.money_contract).transfer_from(
        &e.current_contract_address(),
        &member,
        &rules.owner,
        &rules.fee,
    );
    FeeTaken {
        member,
        fee: rules.fee,
        paid_until: pass.paid_until,
        periods_left: pass.periods_left,
    }
    .publish(e);
}

fn status_of(e: &Env, rules: &Rules, member: Address, pass: Pass) -> Status {
    // The member can change the allowance without this contract, so the money's own answer counts.
    let allowance = TokenClient::new(e, &rules.money_contract)
        .allowance(&member, &e.current_contract_address());
    let fees = (allowance / rules.fee).min(i128::from(pass.periods_left));
    Status {
        member,
        number: pass.number,
        periods: pass.periods,
        fees_taken: pass.fees_taken,
        periods_left: pass.periods_left,
        paid_until: pass.paid_until,
        running: is_running(e, &pass),
        until_ledger: pass.until_ledger,
        may_take: fees * rules.fee,
    }
}

fn keep_pass(e: &Env, member: &Address, pass: &Pass) {
    keep_record(e, &DataKey::PassOf(member.clone()), pass);
}

/// Writes a record and tops up its life.
fn keep_record<V: IntoVal<Env, Val>>(e: &Env, name: &DataKey, value: &V) {
    e.storage().persistent().set(name, value);
    e.storage()
        .persistent()
        .extend_ttl(name, RECORD_TOP_UP_BELOW, RECORD_KEEP);
}

fn keep_contract_alive(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(CONTRACT_TOP_UP_BELOW, CONTRACT_KEEP);
}
