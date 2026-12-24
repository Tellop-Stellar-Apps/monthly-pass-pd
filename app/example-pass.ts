/**
 * The worked example's pass on any day, in the same shape as the contract's
 * answer. Plain sums: no wallet and no network. The club in it presses Collect
 * on the very day each fee is due.
 */

import { STROOPS_PER_UNIT } from '../lib/stellar/network.ts';
import { SPARE_DAYS } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview } from '../lib/stellar/pass.ts';

const PERIODS = 5;
const PERIOD_DAYS = 30;
const FEE = BigInt(5) * STROOPS_PER_UNIT;
/** Noon in Greenwich, so that nearly every place on Earth reads the same day. */
const START = Date.UTC(2027, 0, 1, 12) / 1000;
const DAY = 86_400;
const LEDGERS_A_DAY = DAY / 5;

/** The last day on the slider: ten days after the last period, so that the end is seen too. */
export const EXAMPLE_LAST_DAY = PERIODS * PERIOD_DAYS + 10;
export const EXAMPLE_PERIODS = PERIODS;

/** `endedOn` is the day the member pressed "End", or `null`. A day before it still shows the pass as it was. */
export function exampleOn(day: number, endedOn: number | null, name: string): { readonly pass: MemberPass; readonly overview: PassOverview } {
  const ended = endedOn !== null && day >= endedOn;
  const lastCollect = ended ? endedOn : day;
  const feesTaken = Math.min(PERIODS, 1 + Math.floor(lastCollect / PERIOD_DAYS));
  const periodsLeft = ended ? 0 : PERIODS - feesTaken;
  const now = START + day * DAY;
  const paidUntil = START + feesTaken * PERIOD_DAYS * DAY;
  return {
    overview: {
      name,
      owner: 'GEXAMPLE-WALLET-CLUB',
      moneyContract: 'CEXAMPLE-TEST-MONEY',
      fee: FEE,
      periodDays: PERIOD_DAYS,
      memberCount: 1,
      ledger: 1 + day * LEDGERS_A_DAY,
      now,
    },
    pass: {
      member: 'GEXAMPLE-WALLET-ADA1',
      number: 1,
      periods: PERIODS,
      feesTaken,
      periodsLeft,
      paidUntil,
      running: now < paidUntil,
      untilLedger: 1 + (PERIODS * PERIOD_DAYS + SPARE_DAYS) * LEDGERS_A_DAY,
      mayTake: FEE * BigInt(periodsLeft),
    },
  };
}
