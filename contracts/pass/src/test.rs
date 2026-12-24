//! The pass against the test money's real contract (the Stellar Asset Contract
//! that the SDK registers), never a stand-in for it.
extern crate std;

use std::{rc::Rc, vec, vec::Vec as List};

use super::*;
use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation,
        Deployer as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::StellarAssetClient,
    xdr::{self, WriteXdr as _},
    Event as _, InvokeError, Symbol, TryFromVal,
};

const XLM: i128 = 10_000_000;
const FEE: i128 = 5 * XLM;
const PERIOD_DAYS: u32 = 30;
const PERIOD: u64 = PERIOD_DAYS as u64 * DAY_IN_SECONDS;
/// The test network's own numbers on 2026-12-24.
const NOW: u64 = 1_798_100_000;
const LEDGER: u32 = 6_415_122;
const LONGEST_LIFE: u32 = 180 * DAY;

/// The money's own refusals that a caller of the pass can meet.
const MONEY_ALLOWANCE: u32 = 9;
const MONEY_NOT_ENOUGH: u32 = 10;

struct Club {
    e: Env,
    pass: MonthlyPassClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
}

/// A test environment with the test network's clock and lives, that writes no snapshot files.
fn new_env() -> Env {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.ledger().with_mut(|ledger| {
        ledger.timestamp = NOW;
        ledger.sequence_number = LEDGER;
        ledger.max_entry_ttl = LONGEST_LIFE;
        ledger.min_persistent_entry_ttl = 7 * DAY;
        ledger.min_temp_entry_ttl = DAY;
    });
    e
}

fn publish(
    e: &Env,
    owner: &Address,
    money: &Address,
    period_days: u32,
) -> MonthlyPassClient<'static> {
    let name = String::from_str(e, "Chess Club");
    let values = MonthlyPassArgs::__constructor(owner, money, &name, &FEE, &period_days);
    MonthlyPassClient::new(e, &e.register(MonthlyPass, values))
}

/// A published pass, then every signature mocked. The contract is registered
/// first: a constructor that asked for a signature fails here, as at publish.
fn club_with(period_days: u32) -> Club {
    let e = new_env();
    let owner = Address::generate(&e);
    let money = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let pass = publish(&e, &owner, &money, period_days);
    e.mock_all_auths();
    Club {
        money: TokenClient::new(&e, &money),
        e,
        pass,
        owner,
    }
}

fn club() -> Club {
    club_with(PERIOD_DAYS)
}

impl Club {
    /// A new wallet with this much test money.
    fn wallet(&self, amount: i128) -> Address {
        let wallet = Address::generate(&self.e);
        self.give(&wallet, amount);
        wallet
    }
    fn give(&self, wallet: &Address, amount: i128) {
        StellarAssetClient::new(&self.e, &self.money.address).mint(wallet, &amount);
    }
    /// Joins as the page does: it asks for the last ledger, then names it.
    fn join(&self, member: &Address, periods: u32) {
        self.pass
            .join(member, &periods, &self.pass.join_until(&periods));
    }
    fn try_join(&self, member: &Address, periods: u32) -> Result<(), Refused> {
        refused(
            self.pass
                .try_join(member, &periods, &self.pass.join_until(&periods)),
        )
    }
    fn try_collect(&self, member: &Address) -> Result<(), Refused> {
        refused(self.pass.try_collect(member))
    }
    fn try_leave(&self, member: &Address) -> Result<(), Refused> {
        refused(self.pass.try_leave(member))
    }
    fn status(&self, member: &Address) -> Status {
        self.pass.status(member).unwrap()
    }
    fn allowance(&self, member: &Address) -> i128 {
        self.money.allowance(member, &self.pass.address)
    }
    fn wait(&self, seconds: u64) {
        wait(&self.e, seconds);
    }
    /// Everything a refused call must leave as it was.
    fn all_of(&self, member: &Address) -> (Option<Status>, i128, i128, i128, i128) {
        (
            self.pass.status(member),
            self.allowance(member),
            self.money.balance(member),
            self.money.balance(&self.owner),
            self.money.balance(&self.pass.address),
        )
    }
}

/// Time passes at the network's pace: a ledger every five seconds.
fn wait(e: &Env, seconds: u64) {
    e.ledger().with_mut(|ledger| {
        ledger.timestamp += seconds;
        ledger.sequence_number += (seconds / 5) as u32;
    });
}

/// Why a call was refused.
#[derive(Debug, Eq, PartialEq)]
enum Refused {
    /// By the pass, with its own number.
    Pass(Error),
    /// By the money's contract, with that contract's number.
    Money(u32),
    /// By the network: somebody did not sign.
    NotSigned,
}

fn refused<T: core::fmt::Debug, C: core::fmt::Debug>(
    answer: Result<Result<T, C>, Result<Error, InvokeError>>,
) -> Result<(), Refused> {
    match answer {
        Ok(_) => Ok(()),
        Err(Ok(error)) => Err(Refused::Pass(error)),
        Err(Err(InvokeError::Contract(number))) => Err(Refused::Money(number)),
        Err(Err(InvokeError::Abort)) => Err(Refused::NotSigned),
    }
}

// ---- The ordinary path ----

#[test]
fn a_member_joins_pays_the_first_fee_and_allows_the_rest() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    assert_eq!(club.pass.status(&ada), None);
    assert!(!club.pass.is_member(&ada));
    let until = club.pass.join_until(&5);
    assert_eq!(until, LEDGER + 5 * PERIOD_DAYS * DAY + 7 * DAY);

    club.pass.join(&ada, &5, &until);

    assert_eq!(club.money.balance(&ada), 95 * XLM);
    assert_eq!(club.money.balance(&club.owner), FEE);
    assert_eq!(club.money.balance(&club.pass.address), 0);
    assert_eq!(club.allowance(&ada), 4 * FEE);
    assert!(club.pass.is_member(&ada));
    assert_eq!(
        club.status(&ada),
        Status {
            member: ada,
            number: 1,
            periods: 5,
            fees_taken: 1,
            periods_left: 4,
            paid_until: NOW + PERIOD,
            running: true,
            until_ledger: until,
            may_take: 4 * FEE,
        }
    );
}

#[test]
fn every_agreed_fee_is_taken_and_none_after_it() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 3);
    for taken in 2..=3 {
        club.wait(PERIOD);
        assert!(!club.pass.is_member(&ada));
        club.pass.collect(&ada);
        assert!(club.pass.is_member(&ada));
        assert_eq!(club.status(&ada).fees_taken, taken);
        assert_eq!(club.money.balance(&club.owner), i128::from(taken) * FEE);
    }
    assert_eq!(club.allowance(&ada), 0);
    assert_eq!(club.status(&ada).may_take, 0);
    club.wait(PERIOD);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert_eq!(club.money.balance(&ada), 85 * XLM);
}

#[test]
fn one_period_is_paid_at_once_and_leaves_no_allowance() {
    let club = club();
    let ada = club.wallet(FEE);
    club.join(&ada, 1);
    assert_eq!(club.allowance(&ada), 0);
    assert_eq!(club.status(&ada).periods_left, 0);
    assert_eq!(
        club.try_leave(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert!(club.pass.is_member(&ada));
}

// ---- Who signs ----

/// What the member signs for a `join`: that call, and inside it the money's `approve`.
fn join_signed(club: &Club, member: &Address, periods: u32, until: u32) -> AuthorizedInvocation {
    let e = &club.e;
    let in_all = FEE * i128::from(periods);
    AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            club.pass.address.clone(),
            Symbol::new(e, "join"),
            (member, periods, until).into_val(e),
        )),
        sub_invocations: vec![AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                club.money.address.clone(),
                Symbol::new(e, "approve"),
                (member, &club.pass.address, in_all, until).into_val(e),
            )),
            sub_invocations: vec![],
        }],
    }
}

/// Calls `join` with exactly these signatures and no other: `signer` signs `join(member, periods, until)` and its `approve`.
fn join_as(
    club: &Club,
    signer: &Address,
    member: &Address,
    periods: u32,
    until: u32,
) -> Result<(), Refused> {
    let e = &club.e;
    let in_all = FEE * i128::from(periods);
    e.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &club.pass.address,
            fn_name: "join",
            args: (member, periods, until).into_val(e),
            sub_invokes: &[MockAuthInvoke {
                contract: &club.money.address,
                fn_name: "approve",
                args: (member, &club.pass.address, in_all, until).into_val(e),
                sub_invokes: &[],
            }],
        },
    }]);
    refused(club.pass.try_join(member, &periods, &until))
}

#[test]
fn only_the_member_is_asked_and_only_once() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    let until = club.pass.join_until(&5);
    club.pass.join(&ada, &5, &until);
    assert_eq!(
        club.e.auths(),
        vec![(ada.clone(), join_signed(&club, &ada, 5, until))]
    );

    club.pass.leave(&ada);
    let e = &club.e;
    let leave = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            club.pass.address.clone(),
            Symbol::new(e, "leave"),
            (&ada,).into_val(e),
        )),
        sub_invocations: vec![AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                club.money.address.clone(),
                Symbol::new(e, "approve"),
                (&ada, &club.pass.address, 0_i128, 0_u32).into_val(e),
            )),
            sub_invocations: vec![],
        }],
    };
    assert_eq!(e.auths(), vec![(ada, leave)]);
}

#[test]
fn what_the_member_signed_still_holds_some_ledgers_later() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    let until = club.pass.join_until(&5);
    // The wallet's window is read, the change travels: the ledger is another one now.
    club.wait(100);
    assert_ne!(club.pass.join_until(&5), until);
    assert_eq!(join_as(&club, &ada, &ada, 5, until), Ok(()));
    assert_eq!(club.status(&ada).until_ledger, until);
}

#[test]
fn nobody_joins_or_leaves_for_another_wallet() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    let mallory = club.wallet(100 * XLM);
    let until = club.pass.join_until(&5);
    let before = club.all_of(&ada);

    club.e.set_auths(&[]);
    assert_eq!(
        refused(club.pass.try_join(&ada, &5, &until)),
        Err(Refused::NotSigned)
    );
    assert_eq!(
        join_as(&club, &mallory, &ada, 5, until),
        Err(Refused::NotSigned)
    );
    assert_eq!(club.all_of(&ada), before);

    assert_eq!(join_as(&club, &ada, &ada, 5, until), Ok(()));
    let joined = club.all_of(&ada);
    club.e.set_auths(&[]);
    assert_eq!(club.try_leave(&ada), Err(Refused::NotSigned));
    assert_eq!(club.all_of(&ada), joined);
}

#[test]
fn anyone_collects_with_no_signature_and_only_the_club_is_paid() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 2);
    club.wait(PERIOD);
    club.e.set_auths(&[]);
    club.pass.collect(&ada);
    assert_eq!(club.e.auths(), vec![]);
    assert_eq!(club.money.balance(&club.owner), 2 * FEE);
    assert_eq!(club.money.balance(&ada), 100 * XLM - 2 * FEE);
}

/// A pass paid in the network's native money, between real `G...` wallets, as on the test network.
struct RealClub {
    e: Env,
    pass: MonthlyPassClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
    member: Address,
    member_id: xdr::AccountId,
}

fn real_club() -> RealClub {
    let e = new_env();
    e.ledger()
        .with_mut(|ledger| ledger.base_reserve = 5_000_000);
    let create = xdr::HostFunction::CreateContract(xdr::CreateContractArgs {
        contract_id_preimage: xdr::ContractIdPreimage::Asset(xdr::Asset::Native),
        executable: xdr::ContractExecutable::StellarAsset,
    });
    let money = e.host().invoke_function(create).unwrap();
    let money = Address::try_from_val(&e, &Val::try_from_val(&e, &money).unwrap()).unwrap();
    let (owner, _) = account(&e, 1, 20 * XLM);
    let (member, member_id) = account(&e, 2, 100 * XLM);
    let pass = publish(&e, &owner, &money, PERIOD_DAYS);
    RealClub {
        money: TokenClient::new(&e, &money),
        e,
        pass,
        owner,
        member,
        member_id,
    }
}

/// A funded account of the network, with this much native test money.
fn account(e: &Env, fill: u8, balance: i128) -> (Address, xdr::AccountId) {
    let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
        [fill; 32],
    )));
    let entry = xdr::LedgerEntry {
        last_modified_ledger_seq: 0,
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id.clone(),
            balance: balance as i64,
            seq_num: xdr::SequenceNumber(0),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: xdr::Thresholds([1, 0, 0, 0]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        ext: xdr::LedgerEntryExt::V0,
    };
    let at = xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
        account_id: id.clone(),
    });
    e.host()
        .add_ledger_entry(&Rc::new(at), &Rc::new(entry), None)
        .unwrap();
    let address = xdr::ScVal::Address(xdr::ScAddress::Account(id.clone()));
    (Address::try_from_val(e, &address).unwrap(), id)
}

/// The two steps a wallet takes on the network: a trial run writes down what
/// the sender of the call has to agree to, and some ledgers later the call
/// runs with exactly that and nothing else.
#[test]
fn the_sender_of_the_call_is_the_only_one_who_agrees() {
    let trial = real_club();
    let until = trial.pass.join_until(&5);
    trial
        .e
        .host()
        .set_source_account(trial.member_id.clone())
        .unwrap();
    trial.e.mock_all_auths();
    trial.pass.join(&trial.member, &5, &until);
    let asked = trial.e.host().get_recorded_auth_payloads().unwrap();
    assert_eq!(asked.len(), 1);
    // No address: the network's way to say "the one who sends the call".
    assert_eq!(asked[0].address, None);

    let real = real_club();
    assert_eq!(
        (&real.pass.address, &real.member),
        (&trial.pass.address, &trial.member)
    );
    wait(&real.e, 100);
    real.e
        .host()
        .set_source_account(real.member_id.clone())
        .unwrap();
    real.e.set_auths(&[xdr::SorobanAuthorizationEntry {
        credentials: xdr::SorobanCredentials::SourceAccount,
        root_invocation: asked[0].invocation.clone(),
    }]);
    real.pass.join(&real.member, &5, &until);
    assert_eq!(real.money.balance(&real.member), 95 * XLM);
    assert_eq!(real.money.balance(&real.owner), 25 * XLM);
    assert_eq!(
        real.money.allowance(&real.member, &real.pass.address),
        4 * FEE
    );

    // A month later anyone's call takes the next fee: no wallet agrees to anything.
    wait(&real.e, PERIOD);
    real.e
        .host()
        .set_source_account(account(&real.e, 3, 20 * XLM).1)
        .unwrap();
    real.e.set_auths(&[]);
    real.pass.collect(&real.member);
    assert_eq!(real.money.balance(&real.owner), 30 * XLM);
}

/// The network keeps 1 test XLM in every wallet, so a fee cannot take that one.
#[test]
fn a_real_wallet_needs_one_test_xlm_more_than_the_fee() {
    let club = real_club();
    club.e.mock_all_auths();
    let until = club.pass.join_until(&2);
    let (short, _) = account(&club.e, 4, FEE + XLM - 1);
    let answer = refused(club.pass.try_join(&short, &2, &until));
    assert_eq!(answer, Err(Refused::Money(MONEY_NOT_ENOUGH)));
    let (enough, _) = account(&club.e, 5, FEE + XLM);
    club.pass.join(&enough, &2, &until);
    assert_eq!(club.money.balance(&enough), XLM);
}

// ---- Between a trial run and the real one, while the person reads their wallet's window ----

impl RealClub {
    fn wallet(&self, fill: u8) -> Address {
        account(&self.e, fill, 100 * XLM).0
    }
    fn join(&self, member: &Address) {
        let until = self.pass.join_until(&5);
        self.pass.join(member, &5, &until);
    }
}

type Call = fn(&RealClub, &Address);

/// Which records a call of the wallet `sender` writes, how long each is then, and how much the network counts for the
/// whole call. A record that only lives longer is not among them: the network does not count that as writing it.
fn written(club: &RealClub, sender: u8, call: Call) -> (List<(xdr::LedgerKey, usize)>, [u32; 4]) {
    let stored = || {
        let records = club.e.host().get_stored_entries().unwrap().into_iter();
        let now = records.map(|(key, record)| (key, record.map(|(entry, _life)| entry)));
        now.collect::<List<_>>()
    };
    let (wallet, id) = account(&club.e, sender, 100 * XLM);
    let before = stored();
    // Whoever sends a call signs it with that, and no record of a signature is written.
    club.e.host().set_source_account(id).unwrap();
    call(club, &wallet);
    let used = club.e.cost_estimate().resources();
    let length = |entry: Rc<xdr::LedgerEntry>| entry.to_xdr(xdr::Limits::none()).unwrap().len();
    let changed = stored().into_iter().filter(|now| !before.contains(now));
    (
        changed
            .map(|(key, now)| ((*key).clone(), now.map_or(0, length)))
            .collect(),
        [
            used.disk_read_entries,
            used.memory_read_entries,
            used.write_entries,
            used.write_bytes,
        ],
    )
}

/// The network lets a change touch only the records that its trial run named, and write no more bytes than it did.
/// So a change that lands after others must need exactly what its trial run needed when it was still the first.
#[test]
fn whoever_comes_second_needs_no_more_than_the_trial_run_named() {
    // Each call, its sender, and how many records it writes. Wallets 3 and 4 have a fee due, and wallet 5 is valid.
    let calls: [(&str, u8, Call, u32); 5] = [
        // The contract with its count, the page, the member's pass and allowance, and both wallets.
        ("join", 9, |club, wallet| club.join(wallet), 6),
        // A wallet keeps its number, so only its own records and the money.
        ("join again", 3, |club, wallet| club.join(wallet), 4),
        (
            "pay a due fee",
            3,
            |club, wallet| club.pass.collect(wallet),
            4,
        ),
        (
            "collect from another",
            1,
            |club, _| club.pass.collect(&club.wallet(3)),
            4,
        ),
        // The pass and the allowance.
        ("leave", 5, |club, wallet| club.pass.leave(wallet), 2),
    ];
    for (what, sender, call, records) in calls {
        let make = || {
            let club = real_club();
            club.e.mock_all_auths();
            club.join(&club.wallet(3));
            club.join(&club.wallet(4));
            wait(&club.e, PERIOD);
            club.join(&club.wallet(5));
            wait(&club.e, 100);
            club
        };
        let tried = make();
        let named = written(&tried, sender, call);
        assert_eq!(named.1[2], records, "{what}");

        // Meanwhile others join, pay and leave.
        let club = make();
        for fill in [6, 7, 8] {
            club.join(&club.wallet(fill));
        }
        club.pass.collect(&club.wallet(4));
        club.pass.leave(&club.wallet(7));
        assert_eq!(written(&club, sender, call), named, "{what}");
    }
}

/// Up to 19 others fit on the page beside this member. With one more, the join needs a page that its trial run did
/// not name: the network turns it down whole, and the trial run of a second press names the right one.
#[test]
fn a_join_needs_another_page_only_when_its_page_got_full_meanwhile() {
    let after = |others: u8| {
        let club = real_club();
        club.e.mock_all_auths();
        for fill in 0..others {
            club.join(&club.wallet(100 + fill));
        }
        written(&club, 9, |club, wallet| club.join(wallet))
    };
    let named = after(0);
    assert_eq!(after(1), named);
    assert_eq!(after(19), named);
    assert_ne!(after(20).0, named.0);
}

/// The network counts the bytes that a change writes, so no member may make a page longer than its first one did.
#[test]
fn a_page_never_grows() {
    let club = real_club();
    let e = &club.e;
    e.mock_all_auths();
    let length = || {
        let page: Val = e.as_contract(&club.pass.address, || {
            let page = e.storage().persistent().get(&DataKey::PassPage(0));
            page.unwrap()
        });
        let page = xdr::ScVal::try_from_val(e, &page).unwrap();
        page.to_xdr(xdr::Limits::none()).unwrap().len()
    };
    club.join(&club.member);
    let first = length();
    club.join(&club.wallet(3));
    assert_eq!(length(), first);
    // A contract's address is the only other kind that can join, and it is four bytes shorter.
    let vault = Address::generate(e);
    club.money.transfer(&club.member, &vault, &FEE);
    club.join(&vault);
    assert_eq!(length(), first - 4);
}

// ---- Each refusal, and each limit exactly on it and one to each side ----

#[test]
fn a_member_agrees_to_one_to_five_periods() {
    let club = club();
    let until = club.pass.join_until(&1);
    for periods in [0, 6, u32::MAX] {
        let ada = club.wallet(100 * XLM);
        assert_eq!(
            club.pass.try_join_until(&periods),
            Err(Ok(Error::PeriodsOutOfRange))
        );
        let answer = refused(club.pass.try_join(&ada, &periods, &until));
        assert_eq!(answer, Err(Refused::Pass(Error::PeriodsOutOfRange)));
        assert_eq!(club.pass.status(&ada), None);
    }
    for periods in [1, 5] {
        assert_eq!(club.try_join(&club.wallet(100 * XLM), periods), Ok(()));
    }
}

#[test]
fn the_last_ledger_is_the_one_the_page_was_told_give_or_take_a_day() {
    let club = club();
    let told = club.pass.join_until(&2);
    for until in [0, told - DAY - 1, told + DAY + 1, u32::MAX] {
        let ada = club.wallet(100 * XLM);
        let answer = refused(club.pass.try_join(&ada, &2, &until));
        assert_eq!(answer, Err(Refused::Pass(Error::UntilOutOfDate)));
        assert_eq!(club.pass.status(&ada), None);
    }
    for until in [told - DAY, told + DAY] {
        let ada = club.wallet(100 * XLM);
        club.pass.join(&ada, &2, &until);
        assert_eq!(club.status(&ada).until_ledger, until);
    }
}

#[test]
fn the_club_does_not_join_itself() {
    let club = club();
    club.give(&club.owner, 100 * XLM);
    assert_eq!(
        club.try_join(&club.owner, 1),
        Err(Refused::Pass(Error::OwnerCannotJoin))
    );
    assert_eq!(club.pass.overview().member_count, 0);
}

#[test]
fn a_wallet_with_paid_time_does_not_join_again() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 2);
    let joined = club.all_of(&ada);
    assert_eq!(
        club.try_join(&ada, 2),
        Err(Refused::Pass(Error::PassStillValid))
    );
    club.wait(PERIOD - 1);
    assert!(club.pass.is_member(&ada));
    assert_eq!(
        club.try_join(&ada, 2),
        Err(Refused::Pass(Error::PassStillValid))
    );
    assert_eq!(club.money.balance(&ada), joined.2);

    // The paid time ends exactly now. A new join replaces the old promise and does not add to it.
    club.wait(1);
    assert!(!club.pass.is_member(&ada));
    club.join(&ada, 3);
    assert_eq!(club.allowance(&ada), 2 * FEE);
    let status = club.status(&ada);
    assert_eq!(
        (
            status.number,
            status.periods,
            status.fees_taken,
            status.periods_left
        ),
        (1, 3, 1, 2)
    );
    assert_eq!(status.paid_until, NOW + 2 * PERIOD);
    assert_eq!(club.pass.overview().member_count, 1);
}

#[test]
fn a_fee_is_due_exactly_when_the_paid_time_ends_and_only_once() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NeverJoined))
    );
    club.join(&ada, 3);
    let joined = club.all_of(&ada);
    assert_eq!(club.try_collect(&ada), Err(Refused::Pass(Error::FeeNotDue)));
    club.wait(PERIOD - 1);
    assert_eq!(club.try_collect(&ada), Err(Refused::Pass(Error::FeeNotDue)));
    assert_eq!(club.all_of(&ada), joined);
    club.wait(1);
    assert_eq!(club.try_collect(&ada), Ok(()));
    let paid = club.all_of(&ada);
    assert_eq!(club.try_collect(&ada), Err(Refused::Pass(Error::FeeNotDue)));
    assert_eq!(club.all_of(&ada), paid);
    assert_eq!(club.status(&ada).paid_until, NOW + 2 * PERIOD);
}

#[test]
fn a_late_fee_starts_the_new_period_now_and_takes_no_fee_for_the_gap() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 5);
    // More than two periods go by with nobody to collect.
    let late = 2 * PERIOD + 12_345;
    club.wait(late);
    club.pass.collect(&ada);
    assert_eq!(club.status(&ada).paid_until, NOW + late + PERIOD);
    assert_eq!(club.money.balance(&club.owner), 2 * FEE);
    assert_eq!(club.try_collect(&ada), Err(Refused::Pass(Error::FeeNotDue)));
}

// ---- The end of a pass ----

#[test]
fn after_the_end_no_fee_moves_and_the_paid_time_stays() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    assert_eq!(club.try_leave(&ada), Err(Refused::Pass(Error::NeverJoined)));
    club.join(&ada, 5);
    club.pass.leave(&ada);
    assert_eq!(club.allowance(&ada), 0);
    let left = club.all_of(&ada);
    let status = club.status(&ada);
    assert_eq!(
        (status.fees_taken, status.periods_left, status.may_take),
        (1, 0, 0)
    );
    assert_eq!(
        club.try_leave(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    club.wait(PERIOD - 1);
    assert!(club.pass.is_member(&ada));
    club.wait(1);
    assert!(!club.pass.is_member(&ada));
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert_eq!(club.allowance(&ada), left.1);
    assert_eq!(club.money.balance(&ada), left.2);

    // Even a new allowance given outside this contract brings no fee back.
    let far = club.e.ledger().sequence() + DAY;
    club.money
        .approve(&ada, &club.pass.address, &(50 * XLM), &far);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert_eq!(club.status(&ada).may_take, 0);
}

#[test]
fn a_member_who_left_joins_again_when_the_paid_time_ends_and_starts_clean() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 5);
    club.pass.leave(&ada);
    // The days are paid already: a join now would take a second fee for them.
    assert_eq!(
        club.try_join(&ada, 2),
        Err(Refused::Pass(Error::PassStillValid))
    );
    club.wait(PERIOD);
    club.join(&ada, 2);
    let status = club.status(&ada);
    assert_eq!(
        (
            status.number,
            status.periods,
            status.fees_taken,
            status.periods_left
        ),
        (1, 2, 1, 1)
    );
    assert_eq!(status.may_take, FEE);
    assert_eq!(club.allowance(&ada), FEE);
    club.wait(PERIOD);
    club.pass.collect(&ada);
    club.wait(PERIOD);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert_eq!(club.money.balance(&club.owner), 3 * FEE);
    assert_eq!(club.pass.members(&0, &20).len(), 1);
}

/// The same club, published again over the same money: neither contract can use or end what the other was allowed.
#[test]
fn a_pass_published_again_leaves_the_first_ones_allowance_as_it_was() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 5);
    let again = publish(&club.e, &club.owner, &club.money.address, PERIOD_DAYS);
    assert_eq!(again.status(&ada), None);
    again.join(&ada, &3, &again.join_until(&3));
    again.leave(&ada);
    assert_eq!(club.money.allowance(&ada, &again.address), 0);
    assert_eq!(club.allowance(&ada), 4 * FEE);

    club.wait(PERIOD);
    assert_eq!(club.try_collect(&ada), Ok(()));
    assert_eq!(club.money.balance(&ada), 100 * XLM - 3 * FEE);
    assert_eq!(club.try_leave(&ada), Ok(()));
    assert_eq!(club.allowance(&ada), 0);
}

// ---- The money's own refusals ----

#[test]
fn a_wallet_without_the_first_fee_joins_nothing() {
    let club = club();
    let ada = club.wallet(FEE - 1);
    let before = club.all_of(&ada);
    assert_eq!(
        club.try_join(&ada, 5),
        Err(Refused::Money(MONEY_NOT_ENOUGH))
    );
    assert_eq!(club.all_of(&ada), before);
    assert_eq!(club.pass.overview().member_count, 0);
    // The later fees need not be there yet.
    club.give(&ada, 1);
    assert_eq!(club.try_join(&ada, 5), Ok(()));
    assert_eq!(club.money.balance(&ada), 0);
}

#[test]
fn a_fee_the_wallet_cannot_pay_waits() {
    let club = club();
    let ada = club.wallet(2 * FEE - 1);
    club.join(&ada, 2);
    club.wait(PERIOD);
    let due = club.all_of(&ada);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Money(MONEY_NOT_ENOUGH))
    );
    assert_eq!(club.all_of(&ada), due);
    club.give(&ada, 1);
    assert_eq!(club.try_collect(&ada), Ok(()));
}

#[test]
fn an_allowance_ended_outside_the_app_stops_every_fee() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 3);
    club.money.approve(&ada, &club.pass.address, &0, &0);
    assert_eq!(club.status(&ada).may_take, 0);
    assert_eq!(club.status(&ada).periods_left, 2);
    club.wait(PERIOD);
    let due = club.all_of(&ada);
    assert_eq!(club.try_collect(&ada), Err(Refused::Money(MONEY_ALLOWANCE)));
    assert_eq!(club.all_of(&ada), due);
    // The member can still end the pass here, and join again.
    assert_eq!(club.try_leave(&ada), Ok(()));
    assert_eq!(club.try_join(&ada, 2), Ok(()));
}

#[test]
fn an_allowance_changed_outside_the_app_never_brings_more_than_the_agreed_fees() {
    let club = club();
    let ada = club.wallet(1_000 * XLM);
    club.join(&ada, 3);
    let until = club.status(&ada).until_ledger;
    // One unit short of two fees allows one, and no part of a fee is taken.
    club.money
        .approve(&ada, &club.pass.address, &(2 * FEE - 1), &until);
    assert_eq!(club.status(&ada).may_take, FEE);
    club.money
        .approve(&ada, &club.pass.address, &(500 * XLM), &until);
    assert_eq!(club.status(&ada).may_take, 2 * FEE);
    for _ in 0..2 {
        club.wait(PERIOD);
        club.pass.collect(&ada);
    }
    club.wait(PERIOD);
    assert_eq!(
        club.try_collect(&ada),
        Err(Refused::Pass(Error::NoPeriodsLeft))
    );
    assert_eq!(club.money.balance(&club.owner), 3 * FEE);
}

#[test]
fn the_allowance_ends_after_its_last_ledger() {
    for (after, expected) in [(0, Ok(())), (5, Err(Refused::Money(MONEY_ALLOWANCE)))] {
        let club = club_with(1);
        let ada = club.wallet(100 * XLM);
        club.join(&ada, 2);
        // Two periods of a day and seven days to spare: the last ledger is nine days away.
        club.wait(9 * DAY_IN_SECONDS + after);
        assert_eq!(
            club.e.ledger().sequence() - club.status(&ada).until_ledger,
            (after / 5) as u32
        );
        assert_eq!(club.status(&ada).may_take, if after == 0 { FEE } else { 0 });
        assert_eq!(club.try_collect(&ada), expected);
    }
}

#[test]
fn the_longest_pass_fits_the_longest_life_the_network_gives() {
    let club = club_with(MOST_PERIOD_DAYS);
    let ada = club.wallet(100 * XLM);
    let until = club.pass.join_until(&MOST_PERIODS) + DAY;
    assert_eq!(until - LEDGER, 163 * DAY);
    club.pass.join(&ada, &MOST_PERIODS, &until);
    for _ in 1..MOST_PERIODS {
        club.wait(u64::from(MOST_PERIOD_DAYS) * DAY_IN_SECONDS);
        club.pass.collect(&ada);
    }
    assert_eq!(club.money.balance(&club.owner), 5 * FEE);
}

#[test]
fn a_network_with_a_shorter_life_refuses_the_join_and_keeps_nothing() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    let before = club.all_of(&ada);
    let life = club.pass.join_until(&5) - LEDGER;
    club.e.ledger().set_max_entry_ttl(life - 1);
    assert_eq!(club.try_join(&ada, 5), Err(Refused::Money(MONEY_ALLOWANCE)));
    assert_eq!(club.all_of(&ada), before);
    club.e.ledger().set_max_entry_ttl(life);
    assert_eq!(club.try_join(&ada, 5), Ok(()));
}

// ---- Any order of calls ----

/// What one wallet should have, kept beside the contract's own record.
#[derive(Clone, Copy, Default)]
struct Expected {
    joined: bool,
    periods: u32,
    fees: u32,
    open: bool,
    paid_until: u64,
    until: u32,
    paid_in_all: i128,
}

#[test]
fn no_order_of_calls_takes_more_than_was_agreed() {
    let mut met: List<Result<(), Refused>> = vec![];
    for seed in 1..=6_u64 {
        let club = club();
        let start = 60 * XLM;
        let wallets: List<Address> = (0..3).map(|_| club.wallet(start)).collect();
        let mut expected = [Expected::default(); 3];
        // A small fixed-seed generator (xorshift), so a failure can be run again.
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut next = |below: u64| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state % below
        };
        for _ in 0..200 {
            let who = next(3) as usize;
            let (wallet, model) = (&wallets[who], &mut expected[who]);
            let now = club.e.ledger().timestamp();
            let running = now < model.paid_until;
            let has_a_fee = start - model.paid_in_all >= FEE;
            let answer = match next(5) {
                0 => {
                    let periods = next(5) as u32 + 1;
                    let until = club.pass.join_until(&periods);
                    let answer = club.try_join(wallet, periods);
                    if running {
                        assert_eq!(answer, Err(Refused::Pass(Error::PassStillValid)));
                    } else if !has_a_fee {
                        assert_eq!(answer, Err(Refused::Money(MONEY_NOT_ENOUGH)));
                    } else {
                        assert_eq!(answer, Ok(()));
                        *model = Expected {
                            joined: true,
                            periods,
                            fees: 1,
                            open: true,
                            paid_until: now + PERIOD,
                            until,
                            paid_in_all: model.paid_in_all + FEE,
                        };
                    }
                    answer
                }
                1 | 2 => {
                    let answer = club.try_collect(wallet);
                    if !model.joined {
                        assert_eq!(answer, Err(Refused::Pass(Error::NeverJoined)));
                    } else if !model.open || model.fees == model.periods {
                        assert_eq!(answer, Err(Refused::Pass(Error::NoPeriodsLeft)));
                    } else if running {
                        assert_eq!(answer, Err(Refused::Pass(Error::FeeNotDue)));
                    } else if club.e.ledger().sequence() > model.until {
                        assert_eq!(answer, Err(Refused::Money(MONEY_ALLOWANCE)));
                    } else if !has_a_fee {
                        assert_eq!(answer, Err(Refused::Money(MONEY_NOT_ENOUGH)));
                    } else {
                        assert_eq!(answer, Ok(()));
                        model.fees += 1;
                        model.paid_until = now + PERIOD;
                        model.paid_in_all += FEE;
                    }
                    answer
                }
                3 if next(3) == 0 => {
                    let answer = club.try_leave(wallet);
                    if !model.joined {
                        assert_eq!(answer, Err(Refused::Pass(Error::NeverJoined)));
                    } else if !model.open || model.fees == model.periods {
                        assert_eq!(answer, Err(Refused::Pass(Error::NoPeriodsLeft)));
                    } else {
                        assert_eq!(answer, Ok(()));
                        model.open = false;
                    }
                    answer
                }
                _ => {
                    club.wait(next(PERIOD));
                    Ok(())
                }
            };
            if !met.contains(&answer) {
                met.push(answer);
            }

            // Money in is money out: every fee went to the club, and the contract holds nothing.
            let mut fees_in_all = 0;
            for (wallet, model) in wallets.iter().zip(&expected) {
                assert_eq!(club.money.balance(wallet), start - model.paid_in_all);
                assert!(model.fees <= model.periods);
                fees_in_all += model.paid_in_all;
                if model.joined {
                    let left = if model.open {
                        model.periods - model.fees
                    } else {
                        0
                    };
                    let usable = club.e.ledger().sequence() <= model.until;
                    let status = club.status(wallet);
                    assert_eq!((status.fees_taken, status.periods_left), (model.fees, left));
                    assert_eq!(status.paid_until, model.paid_until);
                    assert_eq!(
                        status.may_take,
                        if usable { i128::from(left) * FEE } else { 0 }
                    );
                    assert_eq!(club.allowance(wallet), status.may_take);
                }
            }
            assert_eq!(club.money.balance(&club.owner), fees_in_all);
            assert_eq!(club.money.balance(&club.pass.address), 0);
        }
    }
    // The loop is worth something only if it met every end a call can have here.
    for end in [
        Refused::Pass(Error::PassStillValid),
        Refused::Pass(Error::NeverJoined),
        Refused::Pass(Error::FeeNotDue),
        Refused::Pass(Error::NoPeriodsLeft),
        Refused::Money(MONEY_ALLOWANCE),
        Refused::Money(MONEY_NOT_ENOUGH),
    ] {
        assert!(met.contains(&Err(end)));
    }
}

// ---- Readings ----

#[test]
fn the_overview_gives_the_rules_the_count_and_the_clock() {
    let club = club();
    club.join(&club.wallet(FEE), 1);
    club.join(&club.wallet(FEE), 2);
    club.wait(50);
    let overview = club.pass.overview();
    assert_eq!(
        overview,
        Overview {
            owner: club.owner.clone(),
            money_contract: club.money.address.clone(),
            pass_name: String::from_str(&club.e, "Chess Club"),
            fee: FEE,
            period_days: PERIOD_DAYS,
            member_count: 2,
            ledger: LEDGER + 10,
            now: NOW + 50,
        }
    );
}

#[test]
fn members_are_listed_newest_first_twenty_at_a_time() {
    let club = club();
    assert_eq!(club.pass.members(&0, &20).len(), 0);
    let wallets: List<Address> = (0..23).map(|_| club.wallet(FEE)).collect();
    for wallet in &wallets {
        club.join(wallet, 2);
    }
    let numbers = |before: u32, most: u32| -> List<u32> {
        club.pass
            .members(&before, &most)
            .iter()
            .map(|status| status.number)
            .collect()
    };
    assert_eq!(numbers(0, 20), (4..=23).rev().collect::<List<_>>());
    assert_eq!(numbers(0, 21), numbers(0, 20));
    assert_eq!(numbers(0, u32::MAX), numbers(0, 20));
    assert_eq!(numbers(0, 19).len(), 19);
    assert!(numbers(0, 0).is_empty());
    assert_eq!(numbers(4, 20), vec![3, 2, 1]);
    assert_eq!(numbers(2, 20), vec![1]);
    assert!(numbers(1, 20).is_empty());
    assert_eq!(numbers(u32::MAX, 1), vec![23]);
    let newest = club.pass.members(&0, &1).get_unchecked(0);
    assert_eq!(newest, club.status(&wallets[22]));
}

/// The last member of one page and the first of the next: nobody is left out or listed twice there.
#[test]
fn the_list_goes_on_from_one_page_to_the_next() {
    let club = club();
    let wallets: List<Address> = (0..41).map(|_| club.wallet(FEE)).collect();
    let page_there = |number: u32| {
        let page = DataKey::PassPage(number);
        club.e.as_contract(&club.pass.address, || {
            club.e.storage().persistent().has(&page)
        })
    };
    // The answer for `before` and `most`, and the members numbered `last` down to `first`.
    let check = |before: u32, most: u32, last: u32, first: u32| {
        let listed = club.pass.members(&before, &most);
        let listed: List<_> = listed.iter().map(|one| (one.number, one.member)).collect();
        let expected = (first..=last).rev();
        let expected: List<_> = expected
            .map(|number| (number, wallets[number as usize - 1].clone()))
            .collect();
        assert_eq!(listed, expected, "{before}, {most}");
    };
    for wallet in &wallets[..20] {
        club.join(wallet, 1);
    }
    // The first page is full, and there is no second one yet.
    assert!(page_there(0) && !page_there(1));
    check(0, 20, 20, 1);
    club.join(&wallets[20], 1);
    assert!(page_there(1));
    check(0, 1, 21, 21);
    check(0, 2, 21, 20);
    check(21, 1, 20, 20);
    check(0, 20, 21, 2);
    for wallet in &wallets[21..] {
        club.join(wallet, 1);
    }
    assert!(page_there(2));
    check(0, 20, 41, 22);
    check(41, 20, 40, 21);
    check(22, 20, 21, 2);
    check(21, 20, 20, 1);
    check(2, 20, 1, 1);
}

#[test]
fn each_change_is_told_to_those_who_follow_the_contract() {
    let club = club();
    let ada = club.wallet(100 * XLM);
    let until = club.pass.join_until(&3);
    let told = |event: xdr::ContractEvent| {
        club.e
            .events()
            .all()
            .filter_by_contract(&club.pass.address)
            .events()
            .contains(&event)
    };
    let fee_taken = |paid_until, periods_left| {
        FeeTaken {
            member: ada.clone(),
            fee: FEE,
            paid_until,
            periods_left,
        }
        .to_xdr(&club.e, &club.pass.address)
    };
    club.pass.join(&ada, &3, &until);
    assert!(told(
        Joined {
            member: ada.clone(),
            periods: 3,
            until_ledger: until
        }
        .to_xdr(&club.e, &club.pass.address)
    ));
    assert!(told(fee_taken(NOW + PERIOD, 2)));
    club.wait(PERIOD);
    club.pass.collect(&ada);
    assert!(told(fee_taken(NOW + 2 * PERIOD, 1)));
    club.pass.leave(&ada);
    assert!(told(
        Left {
            member: ada.clone(),
            paid_until: NOW + 2 * PERIOD
        }
        .to_xdr(&club.e, &club.pass.address)
    ));
}

// ---- The values it is published with, and its life ----

/// Publishes with these values and answers the contract's own refusal, if any.
fn publish_with(name: &str, fee: i128, period_days: u32) -> Option<u32> {
    let answer = std::panic::catch_unwind(|| {
        let e = new_env();
        let (owner, money) = (Address::generate(&e), Address::generate(&e));
        let name = String::from_str(&e, name);
        e.register(
            MonthlyPass,
            MonthlyPassArgs::__constructor(&owner, &money, &name, &fee, &period_days),
        );
    });
    let words = answer.err()?;
    let words = words.downcast_ref::<std::string::String>().unwrap().clone();
    let after = words.split("Error(Contract, #").nth(1).unwrap();
    Some(after.split(')').next().unwrap().parse().unwrap())
}

#[test]
fn each_value_is_checked_when_it_is_published() {
    let long = "x".repeat(40);
    for (name, fee, days) in [("C", 1, 1), (&long, HIGHEST_FEE, 31)] {
        assert_eq!(publish_with(name, fee, days), None);
    }
    for fee in [i128::MIN, -1, 0, HIGHEST_FEE + 1, i128::MAX] {
        assert_eq!(
            publish_with("C", fee, 30),
            Some(Error::FeeOutOfRange as u32)
        );
    }
    for days in [0, 32, u32::MAX] {
        assert_eq!(
            publish_with("C", FEE, days),
            Some(Error::PeriodOutOfRange as u32)
        );
    }
    for name in ["", &"x".repeat(41)] {
        assert_eq!(
            publish_with(name, FEE, 30),
            Some(Error::PassNameOutOfRange as u32)
        );
    }
}

#[test]
fn no_call_pays_for_weeks_of_the_contracts_life() {
    let club = club();
    let life = || {
        club.e
            .deployer()
            .get_contract_instance_ttl(&club.pass.address)
    };
    // The publish gave it two weeks, and a call right after it adds no life.
    assert_eq!(life(), PUBLISH_KEEP);
    club.join(&club.wallet(FEE), 1);
    assert_eq!(life(), PUBLISH_KEEP);
    // A ledger more than six days left: still nothing added.
    club.e
        .ledger()
        .set_sequence_number(LEDGER + PUBLISH_KEEP - CONTRACT_TOP_UP_BELOW - 1);
    let ada = club.wallet(FEE);
    club.join(&ada, 2);
    assert_eq!(life(), CONTRACT_TOP_UP_BELOW + 1);
    // Six days left: back to seven, and no more.
    club.e
        .ledger()
        .set_sequence_number(LEDGER + PUBLISH_KEEP - CONTRACT_TOP_UP_BELOW);
    club.pass.leave(&ada);
    assert_eq!(life(), CONTRACT_KEEP);
}

#[test]
fn a_members_record_lives_thirty_days_from_its_last_change() {
    let club = club_with(1);
    let ada = club.wallet(100 * XLM);
    club.join(&ada, 5);
    let life = |name: DataKey| {
        club.e.as_contract(&club.pass.address, || {
            club.e.storage().persistent().get_ttl(&name)
        })
    };
    assert_eq!(life(DataKey::PassOf(ada.clone())), RECORD_KEEP);
    assert_eq!(life(DataKey::PassPage(0)), RECORD_KEEP);
    club.wait(DAY_IN_SECONDS);
    assert_eq!(life(DataKey::PassOf(ada.clone())), RECORD_TOP_UP_BELOW);
    club.pass.collect(&ada);
    assert_eq!(life(DataKey::PassOf(ada)), RECORD_KEEP);
}

/// A page lives thirty days from its last new member. After that it sleeps: it is still read, and the next join wakes it.
#[test]
fn a_page_that_nobody_joined_for_a_month_still_lists_its_members() {
    let club = club();
    let (ada, bob, cem) = (club.wallet(100 * XLM), club.wallet(FEE), club.wallet(FEE));
    let life = || {
        club.e.as_contract(&club.pass.address, || {
            club.e.storage().persistent().get_ttl(&DataKey::PassPage(0))
        })
    };
    let listed = || -> List<Address> {
        let members = club.pass.members(&0, &20);
        members.iter().map(|status| status.member).collect()
    };
    club.join(&ada, 5);
    club.wait(5 * DAY_IN_SECONDS);
    club.join(&bob, 1);
    assert_eq!(life(), RECORD_KEEP);
    // Its last ledger, and a month after it. Ada's next fee does not touch the page.
    club.wait(30 * DAY_IN_SECONDS);
    club.pass.collect(&ada);
    assert_eq!((life(), listed()), (0, vec![bob.clone(), ada.clone()]));
    club.wait(30 * DAY_IN_SECONDS);
    assert_eq!(listed(), vec![bob.clone(), ada.clone()]);
    club.join(&cem, 1);
    assert_eq!((life(), listed()), (RECORD_KEEP, vec![cem, bob, ada]));
}
