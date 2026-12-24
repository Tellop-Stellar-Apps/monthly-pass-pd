'use client';

/** Joining: how many fees the club may take, what that comes to and until when, then one approval. */

import { StatusRow } from '@/components/ui/toggle-group';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { ChangeEnd, OnStage } from '../lib/stellar/change.ts';
import { PASS_REFUSALS, PERIODS_MOST, joinEnds, joinPass, readOverview } from '../lib/stellar/pass.ts';
import type { PassOverview } from '../lib/stellar/pass.ts';

import type { PassDesk } from './pass-desk.ts';
import { cannotPay, dayWords, moneyWords, periodWords } from './pass-words.ts';
import { WaitButton } from './wallet-card.tsx';
import { walletFirst } from './wallet-first.ts';

export function JoinPanel(props: {
  readonly contractId: string;
  readonly overview: PassOverview;
  readonly desk: PassDesk;
  readonly locale: Locale;
  readonly periods: number;
  readonly onPeriods: (periods: number) => void;
  /** What became of this wallet's last pass, when it had one. */
  readonly before: string | null;
}) {
  const { contractId, overview, desk, locale, periods } = props;
  const until = dayWords(joinEnds(periods, overview), locale);
  const most = moneyWords(overview.fee * BigInt(periods), locale);
  const wallet = desk.wallet.kind === 'connected' ? desk.wallet.address : null;
  const inTheWay = wallet === null ? walletFirst(desk.wallet, t('pass.connectFirst', locale), locale) : cannotPay(desk.wallet, overview.fee, locale);

  // On a page left open for days the last date has moved: the one a person read is the one they approve, or none is.
  const join = async (address: string, onStage: OnStage): Promise<ChangeEnd> => {
    onStage('preparing');
    const now = await readOverview(contractId);
    if (!now.ok) return { ...now, hash: null };
    if (dayWords(joinEnds(periods, now.overview), locale) !== until) return { ok: false, reason: 'call-refused', code: PASS_REFUSALS.untilOutOfDate, hash: null };
    return joinPass(contractId, address, periods, onStage);
  };

  return (
    <div className="pass-panel">
      <h2 dir="auto">{t('pass.joinTitle', locale, { name: overview.name })}</h2>
      {props.before === null ? null : <p>{props.before}</p>}
      <p className="pass-price">
        <strong>{moneyWords(overview.fee, locale)}</strong> {periodWords(overview, locale)}
      </p>
      <div className="pass-choice">
        <p id="how-many-fees">{t('pass.howMany', locale)}</p>
        <StatusRow
          className="pass-numbers"
          disabled={desk.busy}
          label={t('pass.howMany', locale)}
          onValueChange={(next: string) => props.onPeriods(Number(next))}
          options={Array.from({ length: PERIODS_MOST }, (_, at) => ({ value: String(at + 1), label: String(at + 1) }))}
          value={String(periods)}
        />
      </div>
      <p className="pass-promise">{periods === 1 ? t('pass.promiseOne', locale, { most }) : t('pass.promise', locale, { most, date: until })}</p>
      <div className="pass-actions">
        <WaitButton
          busy={desk.busy || wallet === null || inTheWay !== null}
          className="pass-main"
          locale={locale}
          onClick={() => {
            if (wallet !== null) desk.press('join', (onStage) => join(wallet, onStage), t('pass.joined', locale));
          }}
          wait={desk.waitOf('join')}
        >
          {t('pass.joinAction', locale)}
        </WaitButton>
      </div>
      {inTheWay === null ? null : <p className="pass-first">{inTheWay}</p>}
      <p className="pass-small">{periods === 1 ? t('pass.joinNoteOne', locale) : t('pass.joinNote', locale)}</p>
    </div>
  );
}
