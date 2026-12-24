/**
 * The first page of Monthly Pass. The passes live in the `pass` contract; its
 * address comes from the record that Tellop writes when the person publishes
 * it, read here on every request. This server code asks no network: every
 * question to Stellar goes out from the browser.
 */

import { Badge } from '@/components/ui/badge';

import { getLocale, t } from '../lib/i18n/index.js';
import { loadContractRecord } from '../lib/stellar/server.ts';

import { BeforePublishing } from './before-publishing.tsx';
import { PassArea } from './pass-area.tsx';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const locale = getLocale();
  const record = await loadContractRecord('pass');

  return (
    <main className="pass-page" data-tellop-app-marker="ok">
      <div className="pass-shell">
        <header className="pass-head">
          <h1>{t('app.title', locale)}</h1>
          <p>{t('app.tagline', locale)}</p>
          <Badge variant="outline">{t('stellar.testNetwork', locale)}</Badge>
        </header>

        {/* A contract published again has a new address: the working part starts afresh for it. */}
        {record.published ? <PassArea contractId={record.contractId} key={record.contractId} locale={locale} /> : <BeforePublishing locale={locale} />}

        <footer className="pass-know">
          <p>{t('pass.know1', locale)}</p>
          <p>{t('pass.know2', locale)}</p>
          <p>{t('pass.know3', locale)}</p>
        </footer>
      </div>
    </main>
  );
}
