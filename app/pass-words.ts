/** The page's words for money, moments and a contract's "no": plain code, so the server and a check can use it too. */

import { formatDate, formatDecimal, formatTime } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { ChangeRefused } from '../lib/stellar/change.ts';
import { STROOPS_PER_UNIT, formatTestMoney } from '../lib/stellar/network.ts';
import { MONEY_REFUSALS, PASS_REFUSALS } from '../lib/stellar/pass.ts';
import type { PassOverview, PassState } from '../lib/stellar/pass.ts';

import { shortAddress } from './short-address.ts';
import type { WalletSeen } from './wallet-seen.ts';

/** The change under way: the wallet's own pass, or the member whose fee is collected. */
export type Doing = 'join' | 'pay' | 'end' | `G${string}`;

export function moneyWords(amount: bigint, locale: Locale): string {
  return t('stellar.testMoney', locale, { amount: formatDecimal(formatTestMoney(amount), locale) });
}

export function dayWords(seconds: number, locale: Locale): string {
  return formatDate(new Date(seconds * 1000), locale);
}

export function momentWords(seconds: number, locale: Locale): string {
  return t('pass.moment', locale, { date: dayWords(seconds, locale), time: formatTime(new Date(seconds * 1000), locale) });
}

/** How long one fee pays for. */
export function periodWords(overview: PassOverview, locale: Locale): string {
  return overview.periodDays === 1 ? t('pass.everyDay', locale) : t('pass.everyDays', locale, { days: String(overview.periodDays) });
}

export function stateWords(state: PassState, locale: Locale): string {
  if (state === 'due') return t('pass.stateDue', locale);
  if (state === 'valid') return t('pass.stateValid', locale);
  return state === 'valid-last' ? t('pass.stateValidLast', locale) : t('pass.stateOver', locale);
}

/** Why `wallet` cannot pay a fee, when that is already certain: the network keeps 1 test XLM in every wallet. */
export function cannotPay(wallet: WalletSeen, fee: bigint, locale: Locale): string | null {
  if (wallet.kind !== 'connected' || typeof wallet.testMoney !== 'bigint') return null;
  if (wallet.testMoney === BigInt(0)) return t('pass.needsTestMoney', locale);
  return wallet.testMoney < fee + STROOPS_PER_UNIT ? t('pass.refusedNotEnough', locale) : null;
}

/** The app's words for a number the pass or the test money refused with, and for a refusal with none; `undefined` leaves the kit's words for the reason. */
export function refusalWords(end: ChangeRefused, doing: Doing, locale: Locale): string | undefined {
  if (end.reason !== 'call-refused') return undefined;
  switch (end.code) {
    case PASS_REFUSALS.periodsOutOfRange:
      return t('pass.refusedPeriods', locale);
    case PASS_REFUSALS.ownerCannotJoin:
      return t('pass.refusedOwner', locale);
    case PASS_REFUSALS.passStillValid:
      return t('pass.refusedStillValid', locale);
    case PASS_REFUSALS.untilOutOfDate:
      return t('pass.refusedOutOfDate', locale);
    case PASS_REFUSALS.neverJoined:
      return t('pass.refusedNeverJoined', locale);
    case PASS_REFUSALS.feeNotDue:
      return t('pass.refusedNotDue', locale);
    case PASS_REFUSALS.noPeriodsLeft:
      return t('pass.refusedNoneLeft', locale);
    case MONEY_REFUSALS.allowance:
      return t('pass.refusedPermission', locale);
    case MONEY_REFUSALS.notEnough:
      return doing === 'join' || doing === 'pay' || doing === 'end'
        ? t('pass.refusedNotEnough', locale)
        : t('pass.refusedMemberNotEnough', locale, { wallet: shortAddress(doing) });
    case undefined:
      // Others changed the pass after the trial run, so this change needs a record that the trial run did not name:
      // most often the next page of the list of members. No number comes with that, and a second press works.
      return t('pass.refusedChanged', locale);
    default:
      return undefined;
  }
}
