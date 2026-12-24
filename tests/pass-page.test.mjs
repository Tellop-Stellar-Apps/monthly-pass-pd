/**
 * The page before publishing, its worked example and its words: drawn with
 * nothing asked of the network, in English and in Turkish.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CONTRACT_ID, captureConsole, installFakeNetwork } from './fixtures/stellar/fake-network.mjs';
import { leaveAll, openPage } from './fixtures/press/page.mjs';

const { createElement } = await import('react');
const { renderToString } = await import('react-dom/server');
const { t } = await import('../lib/i18n/index.js');
const { TEST_MONEY_CONTRACT } = await import('../lib/stellar/deployment.ts');
const { endedEarly, passState } = await import('../lib/stellar/pass.ts');
const { BeforePublishing } = await import('../app/before-publishing.tsx');
const { EXAMPLE_LAST_DAY, exampleOn } = await import('../app/example-pass.ts');
const { Example } = await import('../app/example.tsx');
const { PassCard, discsOf, moonPath, shareLeft } = await import('../app/pass-card.tsx');
const { dayWords } = await import('../app/pass-words.ts');
const { default: Page } = await import('../app/page.tsx');

const root = fileURLToPath(new URL('../', import.meta.url));
const wordsOf = (locale) => JSON.parse(readFileSync(`${root}lib/i18n/locales/${locale}.json`, 'utf8'));
const plain = (html) => html.replaceAll(/<!--.*?-->/gu, '').replaceAll('&#x27;', "'");
const FEE = BigInt(50_000_000);

/** Draws as the server does, and holds that nothing was asked or written to the console meanwhile. */
function drawn(element) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  try {
    return plain(renderToString(element));
  } finally {
    quiet.restore();
    network.restore();
    assert.deepEqual([network.requests, quiet.seen], [[], []]);
  }
}

test('before publishing: a pass marked as an example, and what goes into each of the five values', () => {
  for (const locale of ['en', 'tr']) {
    const page = drawn(createElement(BeforePublishing, { locale }));
    for (const key of ['pass.exampleBadge', 'pass.exampleNote', 'pass.exampleEnd', 'pass.tellStart', 'stellarValue.pass.owner', 'pass.valueFee', 'pass.valueDays']) {
      assert.ok(page.includes(t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(page.includes(TEST_MONEY_CONTRACT));
    for (const key of ['pass.joinAction', 'pass.collectAction']) assert.ok(!page.includes(`>${t(key, locale)}<`), `${locale}: nothing here can be joined yet`);
  }
  // The guide names the contract's own inputs, in its order.
  const inputs = [...readFileSync(`${root}app/before-publishing.tsx`, 'utf8').matchAll(/input: '(\w+)'/gu)].map(([, name]) => name);
  assert.deepEqual(inputs, Object.keys(JSON.parse(readFileSync(`${root}stellar/contracts/pass.values.json`, 'utf8'))));
});

test('the first page shows the example with no record, and reads the club’s pass once Tellop has written one', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'monthly-pass-'));
  const here = process.cwd();
  try {
    process.chdir(folder);
    const before = drawn(await Page());
    assert.ok(before.includes('data-tellop-app-marker="ok"') && before.includes(t('app.title', 'en')) && before.includes(t('stellar.testNetwork', 'en')));
    assert.ok(before.includes(t('pass.exampleBadge', 'en')) && before.includes(t('pass.know3', 'en')));
    mkdirSync('stellar/contracts', { recursive: true });
    writeFileSync('stellar/contracts/pass.json', JSON.stringify({ contractId: CONTRACT_ID, publishedAt: '2026-12-01T09:00:00Z', wasmSha256: 'a'.repeat(64), checked: false }));
    const after = drawn(await Page());
    assert.ok(after.includes(t('pass.reading', 'en')) && !after.includes(t('pass.exampleBadge', 'en')));
  } finally {
    process.chdir(here);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the example keeps the contract’s rules on every day, wherever the member ends it', () => {
  for (const endedOn of [null, ...Array.from({ length: EXAMPLE_LAST_DAY + 1 }, (_, day) => day)]) {
    // The contract, one day after another: a fee on a day with no paid time left, unless the member has ended the pass.
    let taken = 1;
    let paidTo = 30;
    let left = 4;
    for (let day = 0; day <= EXAMPLE_LAST_DAY; day += 1) {
      if (day >= paidTo && left > 0) [taken, paidTo, left] = [taken + 1, day + 30, left - 1];
      if (day === endedOn) left = 0;
      const { pass, overview } = exampleOn(day, endedOn, 'Club');
      const at = `day ${day}, ended ${endedOn}`;
      assert.deepEqual([pass.feesTaken, pass.periodsLeft, pass.mayTake, pass.running], [taken, left, BigInt(left) * FEE, day < paidTo], at);
      assert.equal(pass.paidUntil - overview.now, (paidTo - day) * 86_400, at);
      assert.equal(passState(pass, overview), day < paidTo ? (left > 0 ? 'valid' : 'valid-last') : 'over', at);
      assert.equal(endedEarly(pass), left === 0 && taken < 5, at);
    }
  }
});

test('the example, dragged and pressed: each fee, an end on any day, and a new start', () => {
  try {
    const page = openPage(createElement(Example, { locale: 'en' }));
    const said = (key, params) => page.text().includes(t(key, 'en', params));
    // The kit's slider answers a key with a list and a drag with a plain number.
    const drag = (to) => {
      page.piece('Slider').onValueChange(to);
      page.text();
    };
    assert.ok(said('pass.tellStart') && said('pass.takenCount', { taken: '1', periods: '5' }));
    drag([29]);
    assert.ok(said('pass.takenCount', { taken: '1', periods: '5' }));
    drag(30);
    assert.ok(said('pass.tellFee', { number: '2' }) && page.text().includes('15 test XLM'));
    drag(125);
    assert.ok(said('pass.tellLast') && page.button(t('pass.exampleEnd', 'en')) === undefined);
    drag(EXAMPLE_LAST_DAY);
    assert.ok(said('pass.tellOver'));
    drag(45);
    page.press(t('pass.exampleEnd', 'en'));
    assert.ok(said('pass.tellEnded') && said('pass.canTakeNone') && page.text().includes('10 test XLM'));
    drag(70);
    assert.ok(said('pass.tellEndedOver') && said('pass.takenCount', { taken: '2', periods: '5' }));
    drag(40);
    assert.ok(said('pass.tellFee', { number: '2' }), 'a day before the end shows the pass as it was');
    drag(70);
    page.press(t('pass.exampleAgain', 'en'));
    assert.ok(said('pass.tellStart') && page.button(t('pass.exampleEnd', 'en')) !== undefined);
  } finally {
    leaveAll();
  }
});

test('the card: the moon wanes with the paid time, and the discs count the fees', () => {
  const share = (day, endedOn = null) => {
    const { pass, overview } = exampleOn(day, endedOn, 'Club');
    return [Number(shareLeft(pass, overview).toFixed(2)), discsOf(pass, overview).join(' ')];
  };
  assert.deepEqual(share(0), [1, 'taken left left left left']);
  assert.deepEqual(share(15), [0.5, 'taken left left left left']);
  assert.deepEqual(share(75, 40), [0, 'taken taken gone gone gone']);
  assert.deepEqual(share(144), [0.2, 'taken taken taken taken taken']);
  // Full, half and nearly new: the lit edge moves from the right side over the middle to the left one.
  assert.deepEqual([1, 0.5, 0.25].map(moonPath), ['M50 2A48 48 0 0 0 50 98A48.00 48 0 0 0 50 2Z', 'M50 2A48 48 0 0 0 50 98A0.00 48 0 0 1 50 2Z', 'M50 2A48 48 0 0 0 50 98A24.00 48 0 0 1 50 2Z']);
});

test('a club’s name is drawn as plain words, and the card shows its date in both languages', () => {
  const { pass, overview } = exampleOn(3, null, '<b>Club</b>');
  for (const locale of ['en', 'tr']) {
    const card = drawn(createElement(PassCard, { locale, overview, pass }));
    assert.ok(card.includes('>&lt;b&gt;Club&lt;/b&gt;</p>'));
    assert.ok(card.includes(dayWords(pass.paidUntil, locale)) && card.includes(t('pass.stateValid', locale)));
  }
});

test('the app’s own words: the same names in both languages, each used, each with the same places to fill', () => {
  const [en, tr] = [wordsOf('en'), wordsOf('tr')];
  const own = Object.keys(en).filter((key) => key.startsWith('pass.'));
  assert.deepEqual(Object.keys(tr).filter((key) => key.startsWith('pass.')).sort(), [...own].sort());
  const code = readdirSync(`${root}app`).filter((name) => /\.tsx?$/u.test(name)).map((name) => readFileSync(`${root}app/${name}`, 'utf8')).join('\n');
  const places = (words) => (words.match(/\{\w+\}/gu) ?? []).sort();
  for (const key of own) {
    assert.ok(code.includes(`t('${key}'`), `${key} is used`);
    assert.deepEqual(places(tr[key]), places(en[key]), key);
    assert.ok(tr[key] !== en[key] || places(en[key]).length > 0, `${key} is written in Turkish`);
  }
});
