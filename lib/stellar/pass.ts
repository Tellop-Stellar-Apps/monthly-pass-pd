/**
 * The app's calls to its `pass` contract (`contracts/pass/`): a club pass paid
 * one period at a time from an allowance.
 *
 *  - Readings, nothing signed: {@link readOverview}, {@link readStatus},
 *    {@link readMembers}, {@link readNewestMembers} and {@link readIsMember}.
 *  - Changes, signed in the connected wallet: {@link joinPass},
 *    {@link collectFee} and {@link leavePass}. Each goes through
 *    `changeContract`, so a slow network never makes a person pay twice.
 *
 * Every answer from the network is checked for its shape; any other shape is
 * `unexpected-answer`. Money is a `bigint` of the test money's smallest units,
 * a time is the network's own clock in seconds. The contract's address comes
 * from `loadContractRecord('pass')` on the server; never written here.
 */

import { changeContract } from './change.ts';
import type { ChangeEnd, OnStage } from './change.ts';
import { readContract } from './contract.ts';
import type { ContractArgument } from './contract.ts';
import { isRecord } from './http.ts';
import { isAccountAddress, isContractAddress } from './network.ts';
import type { Endpoints, StellarProblem } from './network.ts';

/* The contract's own limits (`contracts/pass/src/lib.rs`). */
export const PERIODS_MOST = 5;
export const PERIOD_DAYS_MOST = 31;
export const MEMBERS_MOST = 20;
/** The allowance outlives the agreed periods by these days, for a fee that is collected late. */
export const SPARE_DAYS = 7;
const NAME_MOST_CHARACTERS = 40;

/** Why the contract said no: the `code` beside `call-refused`. 900 to 902 can only meet the one who publishes. */
export const PASS_REFUSALS = Object.freeze({
  periodsOutOfRange: 903,
  ownerCannotJoin: 904,
  passStillValid: 905,
  untilOutOfDate: 906,
  neverJoined: 907,
  feeNotDue: 908,
  noPeriodsLeft: 909,
});

/** Why the test money's own contract said no: its numbers reach the same `code`. */
export const MONEY_REFUSALS = Object.freeze({
  /** The allowance is over, or smaller than the fee: the member ended it elsewhere, or its last ledger has passed. */
  allowance: 9,
  /** The member's wallet has less than the fee and the 1 test XLM or so that the network keeps in it. */
  notEnough: 10,
});

/** A reading that did not go ahead, and why. `code` is the contract's own number when it refused. */
export type PassProblem = { readonly ok: false; readonly reason: StellarProblem; readonly code?: number };

/** The pass, as the contract's `overview` gives it. */
export type PassOverview = {
  readonly name: string;
  /** The club's wallet: every fee goes to it. */
  readonly owner: string;
  readonly moneyContract: string;
  /** The price of one period. */
  readonly fee: bigint;
  readonly periodDays: number;
  /** How many wallets have ever joined: the newest member's number. */
  readonly memberCount: number;
  /** The network's ledger and time at this reading. */
  readonly ledger: number;
  readonly now: number;
};

/** One member's pass, as the contract gives it. */
export type MemberPass = {
  readonly member: string;
  /** The member's number, from 1. It stays the same when the wallet joins again. */
  readonly number: number;
  /** How many periods the last join agreed to, and how many of them were paid. */
  readonly periods: number;
  readonly feesTaken: number;
  /** How many fees may still be taken: 0 once the member ended the pass. */
  readonly periodsLeft: number;
  /** The second the paid time ends. */
  readonly paidUntil: number;
  /** Whether the pass is valid now. */
  readonly running: boolean;
  /** The last ledger in which the allowance can be used: {@link timeOfLedger} gives its time. */
  readonly untilLedger: number;
  /** The most the club can still take, by the money's own record of the allowance. */
  readonly mayTake: bigint;
};

export type OverviewReading = { readonly ok: true; readonly overview: PassOverview } | PassProblem;
/** `pass` is `null` for a wallet that has never joined. */
export type StatusReading = { readonly ok: true; readonly pass: MemberPass | null } | PassProblem;
export type MembersReading = { readonly ok: true; readonly members: readonly MemberPass[] } | PassProblem;
export type IsMemberReading = { readonly ok: true; readonly member: boolean } | PassProblem;

const UNEXPECTED: PassProblem = Object.freeze({ ok: false, reason: 'unexpected-answer' });

function problemOf(answer: { readonly reason: StellarProblem; readonly code?: number }): PassProblem {
  return answer.code === undefined ? { ok: false, reason: answer.reason } : { ok: false, reason: answer.reason, code: answer.code };
}

/* ------------------------------------------------------------------------ */
/* What an answer means                                                     */
/* ------------------------------------------------------------------------ */

/**
 * Where a member's pass stands:
 *  - `valid`: valid now, and the club may take the next fee when the paid time ends;
 *  - `valid-last`: valid now, and no fee can follow: all were paid, the member ended the pass,
 *    or fees were collected so late that the allowance ends before the paid time does;
 *  - `due`: the paid time is over and the next fee can be collected;
 *  - `stopped`: the paid time is over and periods are left, but the allowance is gone;
 *  - `over`: the paid time is over and nothing is left to collect.
 */
export type PassState = 'valid' | 'valid-last' | 'due' | 'stopped' | 'over';

export function passState(pass: MemberPass, overview: PassOverview): PassState {
  const canTake = pass.mayTake > BigInt(0);
  if (pass.running) return canTake && timeOfLedger(pass.untilLedger, overview) >= pass.paidUntil ? 'valid' : 'valid-last';
  if (canTake) return 'due';
  return pass.periodsLeft > 0 ? 'stopped' : 'over';
}

/** Whether the member ended the pass before every agreed fee was paid. */
export function endedEarly(pass: MemberPass): boolean {
  return pass.periodsLeft === 0 && pass.feesTaken < pass.periods;
}

/** About when `ledger` closes, in seconds: the network closes one about every five seconds. */
export function timeOfLedger(ledger: number, overview: PassOverview): number {
  return overview.now + (ledger - overview.ledger) * 5;
}

/** About when the allowance of a join made at the overview's time would end, in seconds. */
export function joinEnds(periods: number, overview: PassOverview): number {
  return overview.now + (periods * overview.periodDays + SPARE_DAYS) * 86_400;
}

/* ------------------------------------------------------------------------ */
/* Shapes                                                                   */
/* ------------------------------------------------------------------------ */

/** A whole number as the network gives a 32-bit one. */
function isWhole(value: unknown, least = 0, most = 4_294_967_295): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most;
}

/** A second as a number: the network gives a `bigint`. The largest is the last one a date can show. */
function secondOf(value: unknown): number | null {
  return typeof value === 'bigint' && value >= BigInt(0) && value <= BigInt(8_640_000_000_000) ? Number(value) : null;
}

function isAddress(value: unknown): value is string {
  return isAccountAddress(value) || isContractAddress(value);
}

function overviewFrom(value: unknown): PassOverview | null {
  if (!isRecord(value)) return null;
  const { owner, fee, ledger, pass_name: name, money_contract: moneyContract, period_days: periodDays, member_count: memberCount } = value;
  const now = secondOf(value.now);
  if (typeof name !== 'string' || name.length === 0 || name.length > NAME_MOST_CHARACTERS) return null;
  if (!isAddress(owner) || !isContractAddress(moneyContract)) return null;
  if (typeof fee !== 'bigint' || fee <= BigInt(0)) return null;
  if (!isWhole(periodDays, 1, PERIOD_DAYS_MOST) || !isWhole(memberCount) || !isWhole(ledger, 1) || now === null) return null;
  return { name, owner, moneyContract, fee, periodDays, memberCount, ledger, now };
}

function passFrom(value: unknown): MemberPass | null {
  if (!isRecord(value)) return null;
  const { member, number, periods, running, fees_taken: feesTaken, periods_left: periodsLeft, until_ledger: untilLedger, may_take: mayTake } = value;
  const paidUntil = secondOf(value.paid_until);
  if (!isAddress(member) || !isWhole(number, 1) || typeof running !== 'boolean' || paidUntil === null) return null;
  if (!isWhole(periods, 1, PERIODS_MOST) || !isWhole(feesTaken, 1, periods)) return null;
  // Every period not paid yet is left, or none is once the member ended the pass.
  if (periodsLeft !== 0 && periodsLeft !== periods - feesTaken) return null;
  if (!isWhole(untilLedger, 1) || typeof mayTake !== 'bigint' || mayTake < BigInt(0)) return null;
  if (periodsLeft === 0 && mayTake !== BigInt(0)) return null;
  return { member, number, periods, feesTaken, periodsLeft, paidUntil, running, untilLedger, mayTake };
}

const address = (value: string): ContractArgument => ({ type: 'address', value });
const whole = (value: number): ContractArgument => ({ type: 'u32', value: BigInt(value) });

/* ------------------------------------------------------------------------ */
/* Readings                                                                 */
/* ------------------------------------------------------------------------ */

/** The pass's rules, how many have joined, and the network's clock. */
export async function readOverview(contractId: string, endpoints?: Endpoints): Promise<OverviewReading> {
  const reading = await readContract(contractId, 'overview', [], endpoints);
  if (!reading.ok) return problemOf(reading);
  const overview = overviewFrom(reading.value);
  return overview === null ? UNEXPECTED : { ok: true, overview };
}

/** One wallet's pass, or `null` when it has never joined. */
export async function readStatus(contractId: string, wallet: string, endpoints?: Endpoints): Promise<StatusReading> {
  if (!isAccountAddress(wallet)) return { ok: false, reason: 'invalid-address' };
  const reading = await readContract(contractId, 'status', [address(wallet)], endpoints);
  if (!reading.ok) return problemOf(reading);
  if (reading.value === null || reading.value === undefined) return { ok: true, pass: null };
  const pass = passFrom(reading.value);
  return pass === null || pass.member !== wallet ? UNEXPECTED : { ok: true, pass };
}

/**
 * The newest members first, at most {@link MEMBERS_MOST} for a call. For the
 * next ones, ask again with `before` as the smallest number so far.
 */
export async function readMembers(contractId: string, before = 0, endpoints?: Endpoints): Promise<MembersReading> {
  if (!isWhole(before)) return { ok: false, reason: 'invalid-value' };
  const reading = await readContract(contractId, 'members', [whole(before), whole(MEMBERS_MOST)], endpoints);
  if (!reading.ok) return problemOf(reading);
  if (!Array.isArray(reading.value) || reading.value.length > MEMBERS_MOST) return UNEXPECTED;
  const members: MemberPass[] = [];
  let below = before === 0 ? Infinity : before;
  for (const item of reading.value) {
    const pass = passFrom(item);
    if (pass === null || pass.number >= below) return UNEXPECTED;
    below = pass.number;
    members.push(pass);
  }
  return { ok: true, members };
}

/** The newest members, about `most` of them: {@link readMembers} again and again, until there are no more or `most` is reached. */
export async function readNewestMembers(contractId: string, most: number, endpoints?: Endpoints): Promise<MembersReading> {
  const members: MemberPass[] = [];
  while (members.length < most) {
    const part = await readMembers(contractId, members.at(-1)?.number ?? 0, endpoints);
    if (!part.ok) return part;
    members.push(...part.members);
    if (part.members.length < MEMBERS_MOST) break;
  }
  return { ok: true, members };
}

/** Whether `wallet` has a valid pass now: the question of a door. */
export async function readIsMember(contractId: string, wallet: string, endpoints?: Endpoints): Promise<IsMemberReading> {
  if (!isAccountAddress(wallet)) return { ok: false, reason: 'invalid-address' };
  const reading = await readContract(contractId, 'is_member', [address(wallet)], endpoints);
  if (!reading.ok) return problemOf(reading);
  return typeof reading.value === 'boolean' ? { ok: true, member: reading.value } : UNEXPECTED;
}

/* ------------------------------------------------------------------------ */
/* Changes                                                                  */
/* ------------------------------------------------------------------------ */

const NO_STAGES: OnStage = () => {};

/**
 * The connected wallet joins for `periods` periods: it allows that many fees
 * and pays the first one now, with one approval. The wallet approves an exact
 * last ledger, so the contract is asked for it first and it is then named in the call.
 */
export async function joinPass(
  contractId: string,
  wallet: string,
  periods: number,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  if (!isWhole(periods, 1, PERIODS_MOST)) return { ok: false, reason: 'invalid-value', hash: null };
  onStage('preparing');
  const until = await readContract(contractId, 'join_until', [whole(periods)], endpoints);
  if (!until.ok) return { ...problemOf(until), hash: null };
  if (!isWhole(until.value, 1)) return { ...UNEXPECTED, hash: null };
  return changeContract(contractId, 'join', [address(wallet), whole(periods), whole(until.value)], wallet, onStage, endpoints);
}

/** The connected wallet, whoever it is, takes the due fee from `member` to the club. It pays only the network's fee. */
export async function collectFee(
  contractId: string,
  wallet: string,
  member: string,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  return changeContract(contractId, 'collect', [address(member)], wallet, onStage, endpoints);
}

/** The connected wallet ends its own pass: the allowance goes to 0, and the paid time stays valid to its end. */
export async function leavePass(
  contractId: string,
  wallet: string,
  onStage: OnStage = NO_STAGES,
  endpoints?: Endpoints,
): Promise<ChangeEnd> {
  return changeContract(contractId, 'leave', [address(wallet)], wallet, onStage, endpoints);
}
