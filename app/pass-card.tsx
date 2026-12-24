/**
 * The pass as a card, and the allowance behind it as two sums. Both only draw:
 * the example, a member's own pass and the club's desk use the same parts.
 *
 * The moon is the time that is paid and not used yet. The small discs are the
 * agreed fees: full is taken, a ring can still be taken, a broken ring never will be.
 */

import type { ReactNode } from 'react';

import { formatDecimal } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { passState, timeOfLedger } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview, PassState } from '../lib/stellar/pass.ts';

import { dayWords, moneyWords, periodWords, stateWords } from './pass-words.ts';
import { shortAddress } from './short-address.ts';

type Tone = 'valid' | 'due' | 'over' | 'open' | 'club';
export type Disc = 'taken' | 'left' | 'gone';

const TONES: Readonly<Record<PassState, Tone>> = { valid: 'valid', 'valid-last': 'valid', due: 'due', stopped: 'over', over: 'over' };

/** The share of the current period that is still ahead, from 0 to 1. */
export function shareLeft(pass: MemberPass, overview: PassOverview): number {
  return pass.running ? Math.min(1, Math.max(0, (pass.paidUntil - overview.now) / (overview.periodDays * 86_400))) : 0;
}

export function discsOf(pass: MemberPass, overview: PassOverview): readonly Disc[] {
  const canFollow = Number(pass.mayTake / overview.fee);
  return Array.from({ length: pass.periods }, (_, at) => (at < pass.feesTaken ? 'taken' : at < pass.feesTaken + canFollow ? 'left' : 'gone'));
}

/** The lit part of a moon of radius 48 around 50,50: its left edge stays, and the right one moves over it as `share` falls. */
export function moonPath(share: number): string {
  const width = (48 * Math.abs(2 * share - 1)).toFixed(2);
  return `M50 2A48 48 0 0 0 50 98A${width} 48 0 0 ${share > 0.5 ? 0 : 1} 50 2Z`;
}

function Moon({ share, locale }: { readonly share: number; readonly locale: Locale }) {
  return (
    <svg aria-label={t('pass.moon', locale, { percent: String(Math.round(share * 100)) })} className="pass-moon" role="img" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="48" />
      {share === 0 ? null : <path d={moonPath(share)} />}
    </svg>
  );
}

function CardFace(props: {
  readonly tone: Tone;
  readonly name: string;
  readonly chip: string;
  readonly label: string;
  readonly value: string;
  readonly share?: number;
  readonly discs?: readonly Disc[];
  readonly foot: ReactNode;
  readonly locale: Locale;
}) {
  return (
    <div className="pass-card" data-tone={props.tone}>
      <div className="pass-card-face">
        <div className="pass-card-top">
          <div>
            <p className="pass-card-name" dir="auto">
              {props.name}
            </p>
            <p className="pass-chip">{props.chip}</p>
          </div>
          {props.share === undefined ? null : <Moon locale={props.locale} share={props.share} />}
        </div>
        <p className="pass-card-value">
          <span>{props.label}</span>
          <strong>{props.value}</strong>
        </p>
        <div className="pass-card-foot">
          {props.discs === undefined ? null : (
            <span aria-hidden="true" className="pass-discs">
              {props.discs.map((disc, at) => (
                <i data-disc={disc} key={at} />
              ))}
            </span>
          )}
          <span>{props.foot}</span>
        </div>
      </div>
    </div>
  );
}

/** One member's pass. */
export function PassCard({ pass, overview, locale }: { readonly pass: MemberPass; readonly overview: PassOverview; readonly locale: Locale }) {
  const state = passState(pass, overview);
  const label = pass.running ? t('pass.validUntil', locale) : state === 'due' ? t('pass.paidEnded', locale) : t('pass.endedOn', locale);
  return (
    <CardFace
      chip={stateWords(state, locale)}
      discs={discsOf(pass, overview)}
      foot={<b title={pass.member}>{t('pass.numberAndWallet', locale, { number: String(pass.number), wallet: shortAddress(pass.member) })}</b>}
      label={label}
      locale={locale}
      name={overview.name}
      share={shareLeft(pass, overview)}
      tone={TONES[state]}
      value={dayWords(pass.paidUntil, locale)}
    />
  );
}

/** The card a wallet would get now, for the fees chosen beside it. `chip` says why it is not theirs yet. */
export function OpenCard(props: { readonly overview: PassOverview; readonly periods: number; readonly chip: string; readonly locale: Locale }) {
  const { overview, locale } = props;
  return (
    <CardFace
      chip={props.chip}
      discs={Array.from({ length: props.periods }, () => 'left' as const)}
      foot={t('pass.priceEvery', locale, { fee: moneyWords(overview.fee, locale), every: periodWords(overview, locale) })}
      label={t('pass.joinValidUntil', locale)}
      locale={locale}
      name={overview.name}
      share={0}
      tone="open"
      value={dayWords(overview.now + overview.periodDays * 86_400, locale)}
    />
  );
}

/** The club's own card: its price in place of a date. */
export function ClubCard({ overview, locale }: { readonly overview: PassOverview; readonly locale: Locale }) {
  return (
    <CardFace
      chip={t('pass.clubChip', locale)}
      foot={t('pass.joinedSoFar', locale, { count: formatDecimal(String(overview.memberCount), locale) })}
      label={t('pass.clubFee', locale, { every: periodWords(overview, locale) })}
      locale={locale}
      name={overview.name}
      tone="club"
      value={moneyWords(overview.fee, locale)}
    />
  );
}

/** What the club has taken on this pass, and the most it can still take. */
export function Allowance({ pass, overview, locale }: { readonly pass: MemberPass; readonly overview: PassOverview; readonly locale: Locale }) {
  const none = pass.mayTake === BigInt(0);
  return (
    <dl className="pass-sums">
      <div>
        <dt>{t('pass.taken', locale)}</dt>
        <dd>{moneyWords(overview.fee * BigInt(pass.feesTaken), locale)}</dd>
        <dd>{t('pass.takenCount', locale, { taken: String(pass.feesTaken), periods: String(pass.periods) })}</dd>
      </div>
      <div data-none={none || undefined}>
        <dt>{t('pass.canTake', locale)}</dt>
        <dd>{moneyWords(pass.mayTake, locale)}</dd>
        <dd>{none ? t('pass.canTakeNone', locale) : t('pass.canTakeUntil', locale, { date: dayWords(timeOfLedger(pass.untilLedger, overview), locale) })}</dd>
      </div>
    </dl>
  );
}
