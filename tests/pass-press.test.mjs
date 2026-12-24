/**
 * The page's working part, pressed as a person presses it, on the stand-in
 * network: a fee is paid once however slow the network is, joining approves the
 * very sum and date on the page, every state offers only what can work, and
 * every "no" has its words.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scValToNative, xdr } from '@stellar/stellar-sdk';

import { ADA, CLUB, FEE, LEDGER, NOW, list, overviewAnswer, passAnswer, times, u32 } from './fixtures/press/answers.mjs';
import { browser, leaveAll, openPage, standInNetwork } from './fixtures/press/page.mjs';
import { connected, goesThroughOnce, words } from './fixtures/press/twice.mjs';
import { CONTRACT_ID, WALLET, invocationOf, readBack, scAddress, scBool, scI128, scU64, simulationError, testAccount } from './fixtures/stellar/fake-network.mjs';

const { createElement } = await import('react');
const { t } = await import('../lib/i18n/index.js');
const { MONEY_REFUSALS, PASS_REFUSALS } = await import('../lib/stellar/pass.ts');
const { PassArea } = await import('../app/pass-area.tsx');
const { BeforePublishing } = await import('../app/before-publishing.tsx');
const { JoinPanel } = await import('../app/join-panel.tsx');
const { dayWords, momentWords, refusalWords } = await import('../app/pass-words.ts');
const { shortAddress } = await import('../app/short-address.ts');

const ME = WALLET.publicKey();
const DAY = 86_400;
const nothing = xdr.ScVal.scvVoid();
const area = () => createElement(PassArea, { contractId: CONTRACT_ID, locale: 'en' });
const said = (page, key, params) => page.text().includes(t(key, 'en', params));
const joinDate = (periods, now = NOW) => dayWords(now + (periods * 30 + 7) * DAY, 'en');

/**
 * The pass contract, with 5 test XLM for 30 days. `passes` starts it: each is
 * `{ number, periods, taken, left, days }`, with `days` of paid time ahead (or
 * behind, below 0). A change happens once the network took it. A check moves
 * the clock with `clock.now`.
 */
function club({ owner = CLUB, passes = {}, count = Object.keys(passes).length } = {}) {
  const clock = { now: NOW };
  const kept = new Map(Object.entries(passes).map(([wallet, { days, ...pass }]) => [wallet, { ...pass, until: NOW + days * DAY }]));
  const calls = [];
  let next = null;
  let done = 0;
  const ledger = () => LEDGER + (clock.now - NOW) / 5;
  const answerOf = (wallet) => {
    const { number, periods, taken, left, until, mayTake = left, lastLedger = LEDGER + 157 * 17_280 } = kept.get(wallet);
    return passAnswer({
      member: scAddress(wallet),
      number: u32(number),
      periods: u32(periods),
      fees_taken: u32(taken),
      periods_left: u32(left),
      paid_until: scU64(until),
      running: scBool(until > clock.now),
      until_ledger: u32(lastLedger),
      may_take: scI128(BigInt(ledger() > lastLedger ? 0 : mayTake) * FEE),
    });
  };
  const answer = ({ name, args }, state) => {
    if (state.landed.length > done) {
      next();
      done = state.landed.length;
    }
    const given = args.map(scValToNative);
    calls.push([name, ...given]);
    if (name === 'overview') return overviewAnswer({ owner: scAddress(owner), member_count: u32(Math.max(count, kept.size)), ledger: u32(ledger()), now: scU64(clock.now) });
    if (name === 'status') return kept.has(given[0]) ? answerOf(given[0]) : nothing;
    if (name === 'members') return list([...kept].filter(([, { number }]) => given[0] === 0 || number < given[0]).sort((one, other) => other[1].number - one[1].number).slice(0, given[1]).map(([wallet]) => answerOf(wallet)));
    if (name === 'join_until') return u32(ledger() + (given[0] * 30 + 7) * 17_280);
    const pass = kept.get(given[0]);
    if (name === 'join') {
      const [wallet, periods, lastLedger] = given;
      if (pass !== undefined && pass.until > clock.now) return { refused: PASS_REFUSALS.passStillValid };
      next = () => kept.set(wallet, { number: pass?.number ?? kept.size + 1, periods, taken: 1, left: periods - 1, until: clock.now + 30 * DAY, lastLedger });
    } else if (name === 'collect') {
      if (pass.until > clock.now) return { refused: PASS_REFUSALS.feeNotDue };
      next = () => Object.assign(pass, { taken: pass.taken + 1, left: pass.left - 1, until: clock.now + 30 * DAY });
    } else {
      assert.equal(name, 'leave');
      if (pass.left === 0) return { refused: PASS_REFUSALS.noPeriodsLeft };
      next = () => Object.assign(pass, { left: 0 });
    }
    return nothing;
  };
  return Object.assign(answer, { calls, clock });
}

/**
 * A new contract for each stand-in network: the checks of {@link goesThroughOnce} each have their own.
 * A page opened once the change went through is opened `days` later, when the same change can be made once more.
 * A page that was open all the time has nothing more to offer.
 */
function freshly(make, days = 0) {
  let network = null;
  let made = null;
  const answer = (call, state) => {
    if (network !== state) [network, made] = [state, make()];
    return made(call, state);
  };
  const element = () => {
    if (network !== null && network.landed.length > 0) {
      // The change itself comes first, then the days.
      made({ name: 'overview', args: [] }, network);
      made.clock.now += days * DAY;
    }
    return area();
  };
  return { answer, element };
}

async function withPage(answer, check, { ready, holds, page: element = area } = {}) {
  const network = standInNetwork(answer, holds);
  try {
    const page = await connected(browser(), element, ready);
    await check(page, network);
    page.leave();
  } finally {
    leaveAll();
    network.restore();
  }
}

const chooseFees = (page, count) => {
  page.piece('ToggleGroup').onValueChange([String(count)]);
  page.text();
};

const mine = (pass) => ({ [ME]: { number: 1, periods: 5, taken: 2, left: 3, days: 12, ...pass } });

goesThroughOnce({
  what: 'joining',
  call: 'join',
  // Past the last date of every join, so that the wallet can join again.
  ...freshly(() => club(), 200),
  holds: (state) => 10_000 - 5 * times(state, 'join'),
  left: '9,995 test XLM',
  ready: 'pass.joinAction',
  start: (page) => page.press(words('pass.joinAction')),
});

goesThroughOnce({
  what: 'paying a fee that is due',
  call: 'collect',
  ...freshly(() => club({ passes: mine({ days: -1 }) }), 31),
  holds: (state) => 10_000 - 5 * times(state, 'collect'),
  left: '9,995 test XLM',
  ready: 'pass.payAction',
  start: (page) => page.press(words('pass.payAction')),
});

goesThroughOnce({
  what: 'collecting a member’s fee',
  call: 'collect',
  ...freshly(() => club({ owner: ME, passes: Object.fromEntries([5, 6, 7].map((fill, at) => [testAccount(fill).publicKey(), { number: at + 1, periods: 5, taken: 1, left: 4, days: -1 - at }])) })),
  holds: (state) => 10_000 + 5 * times(state, 'collect'),
  left: '10,005 test XLM',
  ready: 'pass.collectAction',
  start: (page) => page.press(words('pass.collectAction')),
});

test('joining: the page names the sum and the date, the wallet approves exactly those, and the card becomes valid', async () => {
  const answer = club();
  await withPage(answer, async (page, network) => {
    assert.ok(said(page, 'pass.promise', { most: '25 test XLM', date: joinDate(5) }));
    chooseFees(page, 1);
    assert.ok(said(page, 'pass.promiseOne', { most: '5 test XLM' }) && said(page, 'pass.joinNoteOne'));
    chooseFees(page, 3);
    assert.ok(said(page, 'pass.promise', { most: '15 test XLM', date: joinDate(3) }));
    assert.ok(said(page, 'pass.notJoined'));
    page.press(words('pass.joinAction'));
    await page.until(() => said(page, 'pass.joined'), 'the page says that it went through');
    assert.deepEqual(network.state.landed, ['join']);
    assert.deepEqual(answer.calls.filter(([name]) => name === 'join').at(-1), ['join', ME, 3, LEDGER + 97 * 17_280]);
    assert.ok(said(page, 'pass.stateValid') && said(page, 'pass.takenCount', { taken: '1', periods: '3' }));
    assert.ok(said(page, 'pass.canTakeUntil', { date: joinDate(3) }), 'the same date as before the approval');
    assert.ok(page.text().includes('10 test XLM'));
    await page.until(() => page.text().includes('9,995 test XLM'), 'the wallet is read again');
    assert.equal(page.button(words('pass.joinAction')), undefined);
  }, { ready: 'pass.joinAction', holds: (state) => 10_000 - 5 * times(state, 'join') });
});

test('a page left open for days asks the wallet nothing: it shows the new last date first', async () => {
  const answer = club();
  await withPage(answer, async (page, network) => {
    answer.clock.now += 3 * DAY;
    page.press(words('pass.joinAction'));
    await page.until(() => said(page, 'pass.refusedOutOfDate'), 'the page says that the date moved');
    assert.equal(network.state.approvals, 0);
    assert.ok(said(page, 'pass.promise', { most: '25 test XLM', date: joinDate(5, NOW + 3 * DAY) }));
    page.press(words('pass.joinAction'));
    await page.until(() => said(page, 'pass.joined'), 'the next press goes through');
    assert.deepEqual(network.state.landed, ['join']);
  }, { ready: 'pass.joinAction' });
});

test('ending a pass: nothing more can be taken, the paid days stay, and there is nothing left to end', async () => {
  const answer = club({ passes: mine() });
  await withPage(answer, async (page, network) => {
    assert.ok(page.text().includes('15 test XLM'));
    assert.ok(said(page, 'pass.nextFee', { fee: '5 test XLM', moment: momentWords(NOW + 12 * DAY, 'en') }));
    page.press(words('pass.endAction'));
    await page.until(() => said(page, 'pass.ended'), 'the page says that it is ended');
    assert.deepEqual(network.state.landed, ['leave']);
    assert.ok(said(page, 'pass.canTakeNone') && said(page, 'pass.endedWords') && said(page, 'pass.stateValidLast'));
    assert.equal(page.button(words('pass.endAction')), undefined);
  }, { ready: 'pass.endAction' });
});

test('while a change may still go through, every button for a change rests', async () => {
  await withPage(club({ passes: mine({ days: -1 }) }), async (page, network) => {
    network.state.slow = true;
    page.press(words('pass.payAction'));
    await page.until(() => said(page, 'error.stellarStillPending'), 'the page says it may still go through');
    for (const key of ['pass.payAction', 'pass.endAction']) assert.equal(page.button(words(key)).disabled, true, key);
    network.land();
    page.lineButton().onClick();
    await page.until(() => said(page, 'pass.stateValid'), 'the pass is read again');
    assert.equal(page.button(words('pass.endAction')).disabled, false);
  }, { ready: 'pass.payAction' });
});

test('a join told late, with a pass that cannot be read then: Join stands there again, and one more press asks the wallet nothing', async () => {
  const pass = club();
  const blind = (call, state) => (call.name === 'status' && state.landed.length > 0 ? { refused: 1 } : pass(call, state));
  await withPage(blind, async (page, network) => {
    network.state.slow = true;
    page.press(words('pass.joinAction'));
    await page.until(() => said(page, 'error.stellarStillPending'), 'the page says it may still go through');
    network.land();
    page.lineButton().onClick();
    await page.until(() => said(page, 'wallet.confirmed') && said(page, 'wallet.tryAgain'), 'it went through, and the pass was not read');
    await page.settle();
    assert.equal(page.pressInPlace(), true, 'the button can be pressed');
    await page.until(() => said(page, 'pass.refusedStillValid'), 'the contract says that this wallet has a pass');
    assert.deepEqual([network.state.approvals, network.state.landed], [1, ['join']]);
  }, { ready: 'pass.joinAction' });
});

test('every state offers only what can work, and says what comes next', async () => {
  const actions = ['pass.joinAction', 'pass.payAction', 'pass.endAction', 'pass.collectAction'];
  const rows = [
    ['valid', {}, ['pass.endAction'], ['pass.stateValid', 'pass.validUntil']],
    ['all paid', { taken: 5, left: 0 }, [], ['pass.stateValidLast', 'pass.allPaid', 'pass.canTakeNone']],
    ['ended', { left: 0 }, [], ['pass.stateValidLast', 'pass.endedWords']],
    ['taken back elsewhere', { mayTake: 0 }, [], ['pass.stateValidLast', 'pass.permissionGone']],
    ['its last date passed while valid', { lastLedger: LEDGER - 17_280 }, [], ['pass.stateValidLast', 'pass.permissionEnded', 'pass.canTakeNone']],
    ['the permission ends first', { lastLedger: LEDGER + 17_280 }, ['pass.endAction'], ['pass.stateValidLast', 'pass.permissionShort']],
    ['due', { days: -1 }, ['pass.payAction', 'pass.endAction'], ['pass.stateDue', 'pass.paidEnded']],
    ['stopped', { days: -1, mayTake: 0 }, ['pass.joinAction'], ['pass.stateOver', 'pass.beforeStopped', 'pass.endedOn']],
    ['over', { days: -1, left: 0 }, ['pass.joinAction'], ['pass.stateOver', 'pass.beforeOver']],
  ];
  for (const [what, pass, buttons, sentences] of rows) {
    const network = standInNetwork(club({ passes: mine(pass) }));
    try {
      browser().openTab();
      globalThis.standInVarial.allowed = true;
      const page = openPage(area());
      await page.until(() => said(page, sentences[0]), `${what}: ${sentences[0]}`);
      for (const key of sentences) assert.ok(said(page, key), `${what}: ${key}`);
      assert.deepEqual(actions.filter((key) => page.button(words(key)) !== undefined), buttons, what);
      for (const key of buttons) assert.ok(!page.button(words(key)).disabled, `${what}: ${key} can be pressed`);
      page.leave();
    } finally {
      leaveAll();
      network.restore();
    }
  }
});

test('without a wallet the page asks only for the club’s rules, and says what to do first', async () => {
  const answer = club();
  const network = standInNetwork(answer);
  try {
    browser().openTab();
    const page = openPage(area());
    await page.until(() => page.button(words('wallet.connect'))?.disabled === false && page.button(words('pass.joinAction')) !== undefined, 'the page is read');
    await page.settle();
    assert.deepEqual(answer.calls, [['overview']]);
    assert.ok(said(page, 'pass.connectFirst') && said(page, 'pass.noWallet') && !said(page, 'pass.notJoined'));
    assert.equal(page.press(words('pass.joinAction')), false);
    page.leave();

    const { overview } = await (await import('../lib/stellar/pass.ts')).readOverview(CONTRACT_ID);
    for (const [kind, key] of Object.entries({ preview: 'error.stellarOpenInBrowser', missing: 'error.stellarWalletMissing', 'wrong-network': 'wallet.wrongNetwork', 'not-connected': 'pass.connectFirst' })) {
      const desk = { wallet: { kind }, busy: false, press() {}, waitOf: () => null, keepAsking: () => () => {} };
      const panel = openPage(createElement(JoinPanel, { contractId: CONTRACT_ID, overview, desk, locale: 'en', periods: 5, onPeriods() {}, before: null }));
      assert.ok(said(panel, key), kind);
      assert.equal(panel.button(words('pass.joinAction')).disabled, true, kind);
      panel.leave();
    }
  } finally {
    leaveAll();
    network.restore();
  }
});

test('before publishing: the connected wallet’s whole address stands ready for the owner, and no contract is asked', async () => {
  const answer = club();
  await withPage(answer, async (page) => {
    assert.ok(!said(page, 'guide.connectFirst'));
    assert.equal(page.text().split('\n').filter((line) => line === ME).length, 1);
    assert.deepEqual(answer.calls, []);
  }, { ready: 'wallet.copyAddress', page: () => createElement(BeforePublishing, { locale: 'en' }) });
});

test('a wallet that cannot pay is told before it presses', async () => {
  for (const [holds, key] of [
    [0, 'pass.needsTestMoney'],
    [5, 'pass.refusedNotEnough'],
  ]) {
    await withPage(club(), async (page) => {
      await page.until(() => said(page, key), key);
      assert.equal(page.press(words('pass.joinAction')), false);
    }, { ready: 'pass.joinAction', holds: () => holds });
    await withPage(club({ passes: mine({ days: -1 }) }), async (page) => {
      await page.until(() => said(page, key), key);
      assert.equal(page.press(words('pass.payAction')), false);
      assert.ok(!page.button(words('pass.endAction')).disabled, 'ending costs no fee');
    }, { ready: 'pass.payAction', holds: () => holds });
  }
  // The fee and the 1 test XLM that stays are enough.
  await withPage(club(), async (page) => {
    assert.equal(page.button(words('pass.joinAction')).disabled, false);
  }, { ready: 'pass.joinAction', holds: () => 6 });
});

test('the club’s wallet: due fees with the longest wait first, one press for each, and what is due next', async () => {
  const [first, second, later, done] = [5, 6, 7, 8].map((fill) => testAccount(fill).publicKey());
  const answer = club({
    owner: ME,
    passes: {
      [second]: { number: 1, periods: 5, taken: 1, left: 4, days: -1 },
      [first]: { number: 2, periods: 5, taken: 1, left: 4, days: -3 },
      [done]: { number: 3, periods: 2, taken: 2, left: 0, days: 4 },
      [later]: { number: 4, periods: 5, taken: 1, left: 4, days: 6 },
    },
  });
  await withPage(answer, async (page, network) => {
    const at = (wallet) => page.text().indexOf(shortAddress(wallet));
    assert.ok(at(first) < at(second) && at(second) < at(later));
    assert.ok(said(page, 'pass.nextDue', { wallet: shortAddress(later), moment: momentWords(NOW + 6 * DAY, 'en') }));
    assert.equal(page.buttons().filter((name) => name === words('pass.collectAction')).length, 2);
    assert.equal(page.button(words('pass.joinAction')), undefined, 'the club cannot join its own pass');
    assert.ok(said(page, 'pass.clubAgain'), 'what a second publish leaves behind');

    page.press(words('pass.collectAction'));
    await page.until(() => said(page, 'pass.collected', { fee: '5 test XLM', wallet: shortAddress(first) }), 'the page says whose fee it was');
    assert.deepEqual(answer.calls.filter(([name]) => name === 'collect').at(-1), ['collect', first]);
    assert.equal(page.buttons().filter((name) => name === words('pass.collectAction')).length, 1);
    page.press(words('pass.collectAction'));
    await page.until(() => said(page, 'pass.noneDue'), 'nothing is due');
    assert.deepEqual(network.state.landed, ['collect', 'collect']);
    await page.until(() => page.text().includes('10,010 test XLM'), 'the wallet is read again');
  }, { ready: 'pass.collectAction', holds: (state) => 10_000 + 5 * times(state, 'collect') });
});

test('a member whose wallet is empty is named, and the others can still be collected', async () => {
  const [poor, other] = [5, 6].map((fill) => testAccount(fill).publicKey());
  const real = club({ owner: ME, passes: { [poor]: { number: 1, periods: 2, taken: 1, left: 1, days: -9 }, [other]: { number: 2, periods: 2, taken: 1, left: 1, days: -1 } } });
  const answer = (call, state) => (call.name === 'collect' && scValToNative(call.args[0]) === poor ? { refused: MONEY_REFUSALS.notEnough } : real(call, state));
  await withPage(answer, async (page, network) => {
    page.press(words('pass.collectAction'));
    await page.until(() => said(page, 'pass.refusedMemberNotEnough', { wallet: shortAddress(poor) }), 'the page names the wallet');
    assert.equal(network.state.approvals, 0, 'the wallet was not asked');
    assert.deepEqual(page.buttons().filter((name) => name.startsWith(words('pass.collectAction'))), [words('pass.collectAction'), words('pass.collectAction')]);
  }, { ready: 'pass.collectAction' });
});

test('more members than one reading takes: the page says so and reads the older ones when asked', async () => {
  const passes = Object.fromEntries(Array.from({ length: 103 }, (_, at) => [testAccount(at + 10).publicKey(), { number: at + 1, periods: 5, taken: 1, left: 4, days: at === 0 ? -1 : 3 }]));
  await withPage(club({ owner: ME, passes }), async (page) => {
    assert.ok(said(page, 'pass.noneDue') && said(page, 'pass.membersNewest', { shown: '100', count: '103' }));
    page.press(words('pass.older'));
    await page.until(() => page.button(words('pass.collectAction')) !== undefined, 'the first member’s fee is found');
    assert.equal(page.button(words('pass.older')), undefined);
  }, { ready: 'pass.older' });
});

test('every number the contract or the money refuses with has words of its own, and so has a refusal with none', () => {
  const end = (code) => ({ ok: false, reason: 'call-refused', hash: null, code });
  const all = [...Object.values(PASS_REFUSALS), ...Object.values(MONEY_REFUSALS), undefined].map((code) => refusalWords(end(code), 'join', 'en'));
  assert.equal(new Set(all).size, 10);
  assert.ok(!all.includes(undefined));
  assert.equal(refusalWords(end(MONEY_REFUSALS.notEnough), ADA, 'en'), t('pass.refusedMemberNotEnough', 'en', { wallet: shortAddress(ADA) }));
  // Any other number and any other reason keep the kit's own words.
  for (const other of [end(904_000), { ok: false, reason: 'unreachable', hash: null }]) assert.equal(refusalWords(other, 'join', 'en'), undefined);
});

/** The page over a network where `answer(asked)` comes before the contract's own, while it gives something. `allowed`: the wallet is connected already. */
async function withAnswers(answer, check, { real = club(), allowed = false } = {}) {
  const network = standInNetwork(real);
  globalThis.standInVarial.allowed = allowed;
  const fetched = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const body = init?.body ?? (await input.text?.());
    const asked = typeof body === 'string' && body.startsWith('{') ? JSON.parse(body) : null;
    const instead = asked?.method === 'simulateTransaction' ? answer(asked) : undefined;
    return instead === undefined ? fetched(input, init ?? { method: input.method, body }) : instead;
  };
  try {
    browser().openTab();
    const page = openPage(area());
    await check(page);
    page.leave();
  } finally {
    leaveAll();
    network.restore();
  }
}

test('a cleared test network: the page says so, and the example still shows what a pass does', async () => {
  const gone = (asked) => new Response(JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: simulationError('Error(Storage, MissingValue)') }), { headers: { 'content-type': 'application/json' } });
  await withAnswers(gone, async (page) => {
    await page.until(() => said(page, 'pass.gone'), 'the page says that the contract is gone');
    assert.ok(said(page, 'pass.exampleBadge'));
    assert.equal(page.button(words('pass.joinAction')), undefined);
  });
});

test('an unreachable network has its words, and “Try again” reads the pass', async () => {
  let down = true;
  const answer = () => {
    if (down) throw new Error('refused');
  };
  await withAnswers(answer, async (page) => {
    await page.until(() => said(page, 'error.stellarUnreachable'), 'the page says so');
    assert.ok(said(page, 'pass.unread'));
    down = false;
    page.press(words('wallet.tryAgain'));
    await page.until(() => said(page, 'pass.joinTitle', { name: 'Chess Club' }), 'the pass is there');
    assert.ok(!said(page, 'error.stellarUnreachable'));
  });
});

test('one reading that fails leaves the rest of the page: the wallet’s own pass, and the club’s members', async () => {
  for (const [asked, own, real] of [
    ['status', 'pass.unreadMine', club({ passes: mine() })],
    ['members', 'pass.clubTitle', club({ owner: ME })],
  ]) {
    let down = true;
    const answer = ({ params }) => {
      if (down && invocationOf(readBack(params.transaction)).name === asked) throw new Error('refused');
    };
    await withAnswers(answer, async (page) => {
      await page.until(() => said(page, own) && said(page, 'error.stellarUnreachable'), `${asked}: the page says so`);
      assert.ok(page.text().includes('Chess Club'));
      assert.deepEqual(['pass.joinAction', 'pass.endAction', 'pass.collectAction'].filter((key) => page.button(words(key)) !== undefined), [], asked);
      down = false;
      page.press(words('wallet.tryAgain'));
      await page.until(() => said(page, asked === 'status' ? 'pass.mineTitle' : 'pass.noMembers'), `${asked}: read again`);
      assert.ok(!said(page, 'error.stellarUnreachable'), asked);
    }, { real, allowed: true });
  }
});
