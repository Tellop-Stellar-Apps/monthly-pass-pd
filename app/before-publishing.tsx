'use client';

/** The page before its contract is published: the worked example, what goes into each value, and the wallet whose address the first value may need. */

import { useState } from 'react';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { TEST_MONEY_CONTRACT } from '../lib/stellar/deployment.ts';

import { Example } from './example.tsx';
import { PublishGuide } from './publish-guide.tsx';
import { WalletCard } from './wallet-card.tsx';
import type { WalletSeen } from './wallet-seen.ts';

export function BeforePublishing({ locale }: { readonly locale: Locale }) {
  const [wallet, setWallet] = useState<WalletSeen>({ kind: 'checking' });
  return (
    <>
      <Example locale={locale} />
      <div className="pass-publish">
        <PublishGuide
          locale={locale}
          values={[
            { input: 'owner', words: t('stellarValue.pass.owner', locale), copy: 'own-wallet' },
            { input: 'money_contract', words: t('stellarValue.pass.money_contract', locale), copy: { address: TEST_MONEY_CONTRACT } },
            { input: 'pass_name', words: t('stellarValue.pass.pass_name', locale) },
            { input: 'fee', words: t('pass.valueFee', locale) },
            { input: 'period_days', words: t('pass.valueDays', locale) },
          ]}
          wallet={wallet}
        />
        <WalletCard locale={locale} onWallet={setWallet} />
      </div>
    </>
  );
}
