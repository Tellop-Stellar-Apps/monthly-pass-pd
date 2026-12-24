'use client';

/** The worked example: five periods under a slider, and an "End" that works on any day. Nothing here reaches a network. */

import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { endedEarly, passState } from '../lib/stellar/pass.ts';
import type { MemberPass, PassOverview } from '../lib/stellar/pass.ts';

import { EXAMPLE_LAST_DAY, EXAMPLE_PERIODS, exampleOn } from './example-pass.ts';
import { Allowance, PassCard } from './pass-card.tsx';
import { dayWords } from './pass-words.ts';

/** What just happened, for the day the slider stands on. */
function story(pass: MemberPass, overview: PassOverview, locale: Locale): string {
  if (endedEarly(pass)) return pass.running ? t('pass.tellEnded', locale) : t('pass.tellEndedOver', locale);
  if (passState(pass, overview) === 'over') return t('pass.tellOver', locale);
  if (pass.feesTaken === 1) return t('pass.tellStart', locale);
  return pass.periodsLeft === 0 ? t('pass.tellLast', locale) : t('pass.tellFee', locale, { number: String(pass.feesTaken) });
}

export function Example({ locale }: { readonly locale: Locale }) {
  const [day, setDay] = useState(0);
  const [endedOn, setEndedOn] = useState<number | null>(null);
  const { pass, overview } = exampleOn(day, endedOn, t('pass.exampleClub', locale));
  const startAgain = () => {
    setDay(0);
    setEndedOn(null);
  };

  return (
    <section className="pass-stage" data-pass-example="">
      <div className="pass-stage-card">
        <PassCard locale={locale} overview={overview} pass={pass} />
        <div className="pass-time">
          <div className="pass-time-words">
            <span id="example-day">{t('pass.exampleDrag', locale)}</span>
            <output>{t('pass.exampleDay', locale, { day: String(day + 1), date: dayWords(overview.now, locale) })}</output>
          </div>
          {/* The kit's slider answers a key with a list and a drag with a plain number. */}
          <Slider
            aria-labelledby="example-day"
            className="pass-slider"
            defaultValue={undefined}
            max={EXAMPLE_LAST_DAY}
            min={0}
            onValueChange={(next: number | readonly number[]) => setDay(typeof next === 'number' ? next : (next[0] ?? 0))}
            value={[day]}
          />
          <ol aria-hidden="true" className="pass-time-marks">
            {Array.from({ length: EXAMPLE_PERIODS }, (_, at) => (
              <li key={at}>{t('pass.exampleFee', locale, { number: String(at + 1) })}</li>
            ))}
          </ol>
        </div>
      </div>

      <div className="pass-panel">
        <div className="pass-panel-title">
          <h2>{t('pass.exampleTitle', locale)}</h2>
          <Badge variant="outline">{t('pass.exampleBadge', locale)}</Badge>
        </div>
        <Allowance locale={locale} overview={overview} pass={pass} />
        <p aria-live="polite" className="pass-story">
          {story(pass, overview, locale)}
        </p>
        <div className="pass-actions">
          {pass.periodsLeft > 0 ? (
            <Button className="pass-main" onClick={() => setEndedOn(day)}>
              {t('pass.exampleEnd', locale)}
            </Button>
          ) : (
            <Button className="pass-main" onClick={startAgain} variant="outline">
              {t('pass.exampleAgain', locale)}
            </Button>
          )}
        </div>
        <p className="pass-small">{t('pass.exampleNote', locale)}</p>
      </div>
    </section>
  );
}
