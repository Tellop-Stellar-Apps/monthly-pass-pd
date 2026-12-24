'use client';

/**
 * The working part of the page once the contract is published. It keeps the
 * wallet, the readings and the one change under way, and picks the panel for
 * whoever is connected: joining, a member's own pass, or the club's desk.
 */

import { useCallback, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { PERIODS_MOST, passState, readOverview, readStatus } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview } from '../lib/stellar/pass.ts';

import { ClubDesk, MemberList, useMembers } from './club-desk.tsx';
import type { Members } from './club-desk.tsx';
import { Example } from './example.tsx';
import { HeldChangeLine, useHeldChange } from './held-change.tsx';
import { JoinPanel } from './join-panel.tsx';
import { MyPass } from './my-pass.tsx';
import { NoticeLine } from './notice-line.tsx';
import { ClubCard, OpenCard, PassCard } from './pass-card.tsx';
import { useAskedAgain } from './pass-desk.ts';
import type { Again, PassDesk } from './pass-desk.ts';
import { refusalWords } from './pass-words.ts';
import type { Doing } from './pass-words.ts';
import { useReading } from './reading.ts';
import { problemWords } from './stellar-problems.ts';
import { useChange } from './use-change.ts';
import { OutcomeLine, WalletCard } from './wallet-card.tsx';
import type { WalletSeen } from './wallet-seen.ts';

export function PassArea({ contractId, locale }: { readonly contractId: string; readonly locale: Locale }) {
  const [wallet, setWallet] = useState<WalletSeen>({ kind: 'checking' });
  const [working, setWorking] = useState(false);
  const [changes, setChanges] = useState(0);
  const [doing, setDoing] = useState<Doing | null>(null);
  const [periods, setPeriods] = useState<number>(PERIODS_MOST);
  const lastDoing = useRef<Doing>('join');
  const questions = useRef(new Set<Again>());
  const address = wallet.kind === 'connected' ? wallet.address : null;

  const keepAsking = useCallback((again: Again) => {
    questions.current.add(again);
    return () => {
      questions.current.delete(again);
    };
  }, []);
  const askAll = useCallback(() => Promise.all([...questions.current].map((again) => again())), []);
  const onChanged = useCallback(() => {
    setChanges((count) => count + 1);
    return askAll();
  }, [askAll]);

  const held = useHeldChange(address, () => void onChanged());
  const busy = working || held.hash !== null;
  const change = useChange({ busy, onBusy: setWorking, holds: held.holds, wentThrough: held.wentThrough, onChanged }, (end) => refusalWords(end, lastDoing.current, locale));
  const desk: PassDesk = {
    wallet,
    busy,
    keepAsking,
    press(next, work, done) {
      lastDoing.current = next;
      setDoing(next);
      void change.start(work, done);
    },
    waitOf: (asked) => (asked === doing ? change.wait : null),
  };

  const about = useReading(contractId, () => readOverview(contractId));
  useAskedAgain(desk, about.again);
  const mine = useReading(address === null ? null : `${contractId} ${address}`, () => readStatus(contractId, address ?? ''));
  useAskedAgain(desk, mine.again);
  const overview = about.state.kind === 'read' ? about.state.value.overview : null;
  const isClub = overview !== null && address === overview.owner;
  const members = useMembers(contractId, isClub, desk);

  const missed = missedBy(about.state) ?? missedBy(mine.state) ?? (members.state.kind === 'read' ? members.state.missed : null);
  if (missed === 'contract-not-found') return <Gone locale={locale} onAgain={() => void about.again(true)} />;

  return (
    <>
      {missed === null ? null : (
        <div className="pass-missed">
          <NoticeLine kind="flag">{problemWords(missed, locale)}</NoticeLine>
          <Button className="pass-plain" onClick={() => void askAll()} variant="outline">
            {t('wallet.tryAgain', locale)}
          </Button>
        </div>
      )}
      <div className="pass-stage">
        <div className="pass-stage-card">
          {overview === null ? (
            <div className="pass-card" data-tone="open">
              <p className="pass-card-face pass-card-reading" role="status">
                {about.state.kind === 'problem' ? t('pass.unread', locale) : t('pass.reading', locale)}
              </p>
            </div>
          ) : (
            <Card locale={locale} mine={mine.state} overview={overview} periods={periods} wallet={wallet} />
          )}
        </div>
        {/* How a change ended stands here, under whichever panel the change led to. */}
        <div className="pass-side">
          {overview === null ? null : (
            <Panel contractId={contractId} desk={desk} locale={locale} members={members} mine={mine.state} onPeriods={setPeriods} overview={overview} periods={periods} />
          )}
          <OutcomeLine locale={locale} outcome={change.outcome} />
          <HeldChangeLine busy={working} held={held} locale={locale} />
        </div>
        <div className="pass-wallet">
          <WalletCard locale={locale} onWallet={setWallet} readAgain={changes} />
        </div>
      </div>
      {overview !== null && isClub ? <MemberList locale={locale} members={members} onReadAgain={() => void askAll()} overview={overview} /> : null}
    </>
  );
}

type Mine = ReturnType<typeof useReading<{ readonly pass: MemberPass | null }>>['state'];

/** Why the last question got no answer, if it got none. */
function missedBy(state: Mine | ReturnType<typeof useReading<{ readonly overview: PassOverview }>>['state']) {
  if (state.kind === 'problem') return state.reason;
  return state.kind === 'read' ? state.missed : null;
}

function Card(props: { readonly overview: PassOverview; readonly mine: Mine; readonly wallet: WalletSeen; readonly periods: number; readonly locale: Locale }) {
  const { overview, mine, wallet, locale } = props;
  if (wallet.kind === 'connected' && wallet.address === overview.owner) return <ClubCard locale={locale} overview={overview} />;
  if (mine.kind === 'read' && mine.value.pass !== null) return <PassCard locale={locale} overview={overview} pass={mine.value.pass} />;
  // Nobody is told that they have not joined before their wallet has been asked about.
  const connected = mine.kind === 'problem' ? t('pass.unreadMine', locale) : t('pass.readingMine', locale);
  const chip = mine.kind === 'read' ? t('pass.notJoined', locale) : wallet.kind === 'connected' ? connected : t('pass.noWallet', locale);
  return <OpenCard chip={chip} locale={locale} overview={overview} periods={props.periods} />;
}

function Panel(props: {
  readonly contractId: string;
  readonly overview: PassOverview;
  readonly mine: Mine;
  readonly members: Members;
  readonly desk: PassDesk;
  readonly periods: number;
  readonly onPeriods: (periods: number) => void;
  readonly locale: Locale;
}) {
  const { contractId, overview, mine, desk, locale } = props;
  const connected = desk.wallet.kind === 'connected' ? desk.wallet.address : null;
  if (connected === overview.owner) return <ClubDesk contractId={contractId} desk={desk} locale={locale} members={props.members} overview={overview} wallet={connected} />;
  if (connected !== null && mine.kind !== 'read') return <p role="status">{mine.kind === 'problem' ? t('pass.unreadMine', locale) : t('pass.readingMine', locale)}</p>;
  const pass = mine.kind === 'read' ? mine.value.pass : null;
  const state = pass === null ? null : passState(pass, overview);
  if (pass !== null && state !== 'over' && state !== 'stopped') return <MyPass contractId={contractId} desk={desk} locale={locale} overview={overview} pass={pass} />;
  const before = state === null ? null : state === 'stopped' ? t('pass.beforeStopped', locale) : t('pass.beforeOver', locale);
  return <JoinPanel before={before} contractId={contractId} desk={desk} locale={locale} onPeriods={props.onPeriods} overview={overview} periods={props.periods} />;
}

/** The test network was cleared, and the pass went with it. The example still shows what it does. */
function Gone({ locale, onAgain }: { readonly locale: Locale; readonly onAgain: () => void }) {
  return (
    <>
      <div className="pass-missed">
        <NoticeLine kind="flag">{t('pass.gone', locale)}</NoticeLine>
        <Button className="pass-plain" onClick={onAgain} variant="outline">
          {t('wallet.tryAgain', locale)}
        </Button>
      </div>
      <Example locale={locale} />
    </>
  );
}
