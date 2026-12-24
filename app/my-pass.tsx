'use client';

/** The connected wallet's own pass, while it is valid or its next fee is due: what was taken, what can still be taken, and the end. */

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { collectFee, endedEarly, leavePass, passState } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview } from '../lib/stellar/pass.ts';

import { Allowance } from './pass-card.tsx';
import type { PassDesk } from './pass-desk.ts';
import { cannotPay, moneyWords, momentWords } from './pass-words.ts';
import { WaitButton } from './wallet-card.tsx';

/** What comes next, in words. */
function nextWords(pass: MemberPass, overview: PassOverview, locale: Locale): string {
  const state = passState(pass, overview);
  if (state === 'due') return t('pass.dueWords', locale, { fee: moneyWords(overview.fee, locale) });
  if (state === 'valid') return t('pass.nextFee', locale, { fee: moneyWords(overview.fee, locale), moment: momentWords(pass.paidUntil, locale) });
  if (endedEarly(pass)) return t('pass.endedWords', locale);
  if (pass.periodsLeft === 0) return t('pass.allPaid', locale);
  if (pass.mayTake > BigInt(0)) return t('pass.permissionShort', locale);
  // The money answers 0 in both cases: the last date passed, or the member took the permission back.
  return pass.untilLedger < overview.ledger ? t('pass.permissionEnded', locale) : t('pass.permissionGone', locale);
}

export function MyPass(props: { readonly contractId: string; readonly pass: MemberPass; readonly overview: PassOverview; readonly desk: PassDesk; readonly locale: Locale }) {
  const { contractId, pass, overview, desk, locale } = props;
  const due = passState(pass, overview) === 'due';
  const inTheWay = due ? cannotPay(desk.wallet, overview.fee, locale) : null;
  return (
    <div className="pass-panel">
      <h2>{t('pass.mineTitle', locale)}</h2>
      <Allowance locale={locale} overview={overview} pass={pass} />
      <p className="pass-story">{nextWords(pass, overview, locale)}</p>
      {/* With nothing left to take there is nothing to end. */}
      {pass.mayTake === BigInt(0) ? null : (
        <>
          <div className="pass-actions">
            {due ? (
              <WaitButton
                busy={desk.busy || inTheWay !== null}
                className="pass-main"
                locale={locale}
                onClick={() => desk.press('pay', (onStage) => collectFee(contractId, pass.member, pass.member, onStage), t('pass.paid', locale))}
                wait={desk.waitOf('pay')}
              >
                {t('pass.payAction', locale)}
              </WaitButton>
            ) : null}
            <WaitButton
              busy={desk.busy}
              className="pass-main"
              locale={locale}
              onClick={() => desk.press('end', (onStage) => leavePass(contractId, pass.member, onStage), t('pass.ended', locale))}
              variant="outline"
              wait={desk.waitOf('end')}
            >
              {t('pass.endAction', locale)}
            </WaitButton>
          </div>
          {inTheWay === null ? null : <p className="pass-first">{inTheWay}</p>}
          <p className="pass-small">{due ? t('pass.endNoteDue', locale) : t('pass.endNote', locale)}</p>
        </>
      )}
    </div>
  );
}
