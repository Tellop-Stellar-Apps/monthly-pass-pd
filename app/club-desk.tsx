'use client';

/** The club's side: a fee that is due is collected with one press for each member, and the other members are listed with what comes next. */

import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { formatDecimal } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { collectFee, passState, readNewestMembers } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview } from '../lib/stellar/pass.ts';

import { NoticeLine } from './notice-line.tsx';
import { useAskedAgain } from './pass-desk.ts';
import type { PassDesk } from './pass-desk.ts';
import { dayWords, moneyWords, momentWords, stateWords } from './pass-words.ts';
import type { Doing } from './pass-words.ts';
import { useReading } from './reading.ts';
import { shortAddress } from './short-address.ts';
import { problemWords } from './stellar-problems.ts';
import { WaitButton } from './wallet-card.tsx';

/** How many members one press reads: five questions to the network. */
const AT_A_TIME = 100;

/** Members whose fee is due, the longest waiting first; and the valid one whose fee is due next. */
export function clubWork(members: readonly MemberPass[], overview: PassOverview) {
  const soonest = (one: MemberPass, other: MemberPass) => one.paidUntil - other.paidUntil;
  const inState = (state: string) => members.filter((pass) => passState(pass, overview) === state).sort(soonest);
  const due = inState('due');
  return { due, next: inState('valid')[0] ?? null, others: members.filter((pass) => !due.includes(pass)) };
}

export function useMembers(contractId: string, wanted: boolean, desk: PassDesk) {
  const [most, setMost] = useState(AT_A_TIME);
  const { state, again } = useReading(wanted ? `${contractId} ${most}` : null, () => readNewestMembers(contractId, most));
  useAskedAgain(desk, again);
  return { state, again, more: () => setMost(most + AT_A_TIME) };
}

export type Members = ReturnType<typeof useMembers>;

export function ClubDesk(props: { readonly contractId: string; readonly overview: PassOverview; readonly members: Members; readonly desk: PassDesk; readonly wallet: string; readonly locale: Locale }) {
  const { contractId, overview, members, desk, wallet, locale } = props;
  return (
    <div className="pass-panel">
      <h2>{t('pass.clubTitle', locale)}</h2>
      {members.state.kind === 'problem' ? (
        <>
          <NoticeLine kind="refused">{problemWords(members.state.reason, locale)}</NoticeLine>
          <Button className="pass-plain" onClick={() => void members.again(true)} variant="outline">
            {t('wallet.tryAgain', locale)}
          </Button>
        </>
      ) : null}
      {members.state.kind === 'reading' ? <p role="status">{t('pass.membersReading', locale)}</p> : null}
      {members.state.kind === 'read' ? <Due contractId={contractId} desk={desk} locale={locale} members={members.state.value.members} overview={overview} wallet={wallet} /> : null}
      <p className="pass-small">{t('pass.clubNote', locale)}</p>
      <p className="pass-small">{t('pass.clubCannotJoin', locale)}</p>
      <p className="pass-small">{t('pass.clubAgain', locale)}</p>
    </div>
  );
}

function Due(props: { readonly contractId: string; readonly members: readonly MemberPass[]; readonly overview: PassOverview; readonly desk: PassDesk; readonly wallet: string; readonly locale: Locale }) {
  const { contractId, overview, desk, wallet, locale } = props;
  const { due, next } = clubWork(props.members, overview);
  return (
    <>
      {due.length === 0 ? <p className="pass-story">{props.members.length === 0 ? t('pass.noMembers', locale) : t('pass.noneDue', locale)}</p> : null}
      {due.length === 0 ? null : (
        <ul className="pass-due">
          {due.map((pass) => {
            const doing = pass.member as Doing;
            return (
              <li key={pass.member}>
                <p>
                  <b title={pass.member}>{t('pass.numberAndWallet', locale, { number: String(pass.number), wallet: shortAddress(pass.member) })}</b>
                  <span>{t('pass.dueSince', locale, { moment: momentWords(pass.paidUntil, locale) })}</span>
                </p>
                <WaitButton
                  busy={desk.busy}
                  className="pass-collect"
                  locale={locale}
                  onClick={() =>
                    desk.press(
                      doing,
                      (onStage) => collectFee(contractId, wallet, pass.member, onStage),
                      t('pass.collected', locale, { fee: moneyWords(overview.fee, locale), wallet: shortAddress(pass.member) }),
                    )
                  }
                  wait={desk.waitOf(doing)}
                >
                  {t('pass.collectAction', locale)}
                </WaitButton>
              </li>
            );
          })}
        </ul>
      )}
      {next === null ? null : <p>{t('pass.nextDue', locale, { wallet: shortAddress(next.member), moment: momentWords(next.paidUntil, locale) })}</p>}
    </>
  );
}

/** Every member read so far with no fee due now, newest first. */
export function MemberList(props: { readonly overview: PassOverview; readonly members: Members; readonly onReadAgain: () => void; readonly locale: Locale }) {
  const { overview, members, locale } = props;
  if (members.state.kind !== 'read') return null;
  const read = members.state.value.members;
  const { others } = clubWork(read, overview);
  const all = read.length >= overview.memberCount;
  if (others.length === 0 && all) return null;
  return (
    <section className="pass-members">
      <div className="pass-panel-title">
        <h2>{t('pass.othersTitle', locale)}</h2>
        <Button className="pass-plain" onClick={props.onReadAgain} variant="outline">
          {t('pass.readAgain', locale)}
        </Button>
      </div>
      <ol>
        {others.map((pass) => {
          const state = passState(pass, overview);
          return (
            <li key={pass.member}>
              <b title={pass.member}>{t('pass.numberAndWallet', locale, { number: String(pass.number), wallet: shortAddress(pass.member) })}</b>
              <span className="pass-mark" data-state={state}>
                {stateWords(state, locale)}
              </span>
              <span>{pass.running ? t('pass.until', locale, { date: dayWords(pass.paidUntil, locale) }) : t('pass.endedDay', locale, { date: dayWords(pass.paidUntil, locale) })}</span>
              <span>{t('pass.takenCount', locale, { taken: String(pass.feesTaken), periods: String(pass.periods) })}</span>
            </li>
          );
        })}
      </ol>
      {all ? null : (
        <div className="pass-older">
          <p>{t('pass.membersNewest', locale, { shown: formatDecimal(String(read.length), locale), count: formatDecimal(String(overview.memberCount), locale) })}</p>
          <Button className="pass-plain" onClick={members.more} variant="outline">
            {t('pass.older', locale)}
          </Button>
        </div>
      )}
    </section>
  );
}
