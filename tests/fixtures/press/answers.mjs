/** What the stand-in test network answers to this app's own questions; `state.landed` names the calls that went through. */

import { StrKey, xdr } from '@stellar/stellar-sdk';

import { FRIEND, scAddress, scBool, scI128, scU64, testAccount } from '../stellar/fake-network.mjs';

export const u32 = (value) => xdr.ScVal.scvU32(value);
export const text = (value) => xdr.ScVal.scvString(value);
export const list = (values) => xdr.ScVal.scvVec(values);
/** A record as a contract answers it: its names in order. */
export const record = (fields) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name] })),
  );
export const XLM = BigInt(10_000_000);
export const times = (state, name) => state.landed.filter((landed) => landed === name).length;

export const ADA = FRIEND.publicKey();
export const CLUB = testAccount(4).publicKey();
export const MONEY = StrKey.encodeContract(Buffer.alloc(32, 5));
export const NOW = 1_798_100_000;
export const LEDGER = 6_415_122;
export const UNTIL = LEDGER + 157 * 17_280;
export const FEE = BigInt(5) * XLM;

/** The club's pass, with 5 test XLM for 30 days, as the contract gives it. */
export const overviewAnswer = (changed = {}) =>
  record({
    owner: scAddress(CLUB),
    money_contract: scAddress(MONEY),
    pass_name: text('Chess Club'),
    fee: scI128(FEE),
    period_days: u32(30),
    member_count: u32(2),
    ledger: u32(LEDGER),
    now: scU64(NOW),
    ...changed,
  });

/** A member of five periods who paid two of them. */
export const passAnswer = (changed = {}) =>
  record({
    member: scAddress(ADA),
    number: u32(1),
    periods: u32(5),
    fees_taken: u32(2),
    periods_left: u32(3),
    paid_until: scU64(NOW + 86_400),
    running: scBool(true),
    until_ledger: u32(UNTIL),
    may_take: scI128(BigInt(3) * FEE),
    ...changed,
  });
