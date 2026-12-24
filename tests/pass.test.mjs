/**
 * The app's calls to its pass contract (`lib/stellar/pass.ts`), against the
 * kit's stand-in networks. Nothing reaches the network.
 *
 * Held here: each reading is one read-only call whose answer is checked part by
 * part; a join names the very ledger the contract just gave, and its one
 * approval covers the money's own `approve`; a call that needs another
 * wallet's signature never reaches the wallet; refusals keep their numbers;
 * a slow network never takes a second fee.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';

import { ADA, CLUB, FEE, LEDGER, MONEY, NOW, UNTIL, list, overviewAnswer, passAnswer, text, times, u32 } from './fixtures/press/answers.mjs';
import { browser, standInNetwork } from './fixtures/press/page.mjs';
import {
  CONTRACT_ID,
  ENDPOINTS,
  WALLET,
  installFakeNetwork,
  invocationOf,
  ledgerEntriesForAccount,
  readBack,
  scAddress,
  scBool,
  scI128,
  scU64,
  simulationError,
  simulationSuccess,
  sourceAccountSignatureEntry,
} from './fixtures/stellar/fake-network.mjs';

const {
  MEMBERS_MOST,
  MONEY_REFUSALS,
  PASS_REFUSALS,
  PERIODS_MOST,
  PERIOD_DAYS_MOST,
  SPARE_DAYS,
  collectFee,
  endedEarly,
  joinEnds,
  joinPass,
  leavePass,
  passState,
  readIsMember,
  readMembers,
  readNewestMembers,
  readOverview,
  readStatus,
  timeOfLedger,
} = await import('../lib/stellar/pass.ts');

const ME = WALLET.publicKey();
/** Runs `check` on a network that answers every trial run by `answer(call)`, and gives the calls it was asked. */
async function onNetwork(answer, check) {
  const network = installFakeNetwork();
  const asked = [];
  network.rpc('getLedgerEntries', () => ledgerEntriesForAccount(WALLET));
  network.rpc('simulateTransaction', ({ transaction }) => {
    const call = invocationOf(readBack(transaction));
    asked.push({ name: call.name, args: call.args.map(scValToNative) });
    const value = answer(call);
    return value instanceof xdr.ScVal ? simulationSuccess(value) : value;
  });
  try {
    await check(network);
  } finally {
    network.restore();
  }
  assert.deepEqual(network.unexpected, []);
  return asked;
}

const UNEXPECTED = { ok: false, reason: 'unexpected-answer' };

/** `read` answers `unexpected-answer` for each of these answers. */
async function refusesEach(read, answers) {
  for (const [what, answer] of answers) {
    await onNetwork(() => answer, async () => assert.deepEqual(await read(), UNEXPECTED, what));
  }
}

test('the contract and this file agree on every limit and every refusal number', () => {
  const source = readFileSync(new URL('../contracts/pass/src/lib.rs', import.meta.url), 'utf8');
  const limit = (name) => Number(new RegExp(`const ${name}: u32 = (\\d+)`, 'u').exec(source)[1]);
  assert.deepEqual([limit('MOST_PERIODS'), limit('MOST_PERIOD_DAYS'), limit('MOST_LISTED'), limit('SPARE')], [PERIODS_MOST, PERIOD_DAYS_MOST, MEMBERS_MOST, SPARE_DAYS]);
  const refusals = [...source.matchAll(/^ {4}([A-Z]\w+) = (9\d\d),$/gmu)].map(([, name, number]) => [name[0].toLowerCase() + name.slice(1), Number(number)]);
  assert.equal(refusals.length, 10);
  assert.deepEqual(Object.fromEntries(refusals.filter(([, number]) => number >= 903)), { ...PASS_REFUSALS });
});

test('the overview is one reading, in the page’s own names', async () => {
  const asked = await onNetwork(() => overviewAnswer(), async () => {
    assert.deepEqual(await readOverview(CONTRACT_ID, ENDPOINTS), {
      ok: true,
      overview: { name: 'Chess Club', owner: CLUB, moneyContract: MONEY, fee: FEE, periodDays: 30, memberCount: 2, ledger: LEDGER, now: NOW },
    });
  });
  assert.deepEqual(asked, [{ name: 'overview', args: [] }]);
});

test('an overview with any wrong part is an unexpected answer', async () => {
  const wrong = {
    pass_name: [text(''), text('x'.repeat(41)), u32(1)],
    owner: [text('a wallet')],
    money_contract: [scAddress(CLUB)],
    fee: [scI128(0), scI128(-1), u32(5)],
    period_days: [u32(0), u32(PERIOD_DAYS_MOST + 1)],
    member_count: [scBool(true)],
    ledger: [u32(0)],
    now: [u32(NOW), scU64('18446744073709551615')],
  };
  const answers = Object.entries(wrong).flatMap(([name, values]) => values.map((value, at) => [`${name} ${at}`, overviewAnswer({ [name]: value })]));
  await refusesEach(() => readOverview(CONTRACT_ID, ENDPOINTS), [['nothing', xdr.ScVal.scvVoid()], ...answers]);
  for (const edge of [{ pass_name: text('x'.repeat(40)) }, { period_days: u32(1) }, { period_days: u32(PERIOD_DAYS_MOST) }, { fee: scI128(1) }]) {
    await onNetwork(() => overviewAnswer(edge), async () => assert.equal((await readOverview(CONTRACT_ID, ENDPOINTS)).ok, true));
  }
});

test('a wallet’s pass is one reading, and a wallet that never joined has none', async () => {
  const asked = await onNetwork(() => passAnswer(), async () => {
    assert.deepEqual(await readStatus(CONTRACT_ID, ADA, ENDPOINTS), {
      ok: true,
      pass: {
        member: ADA,
        number: 1,
        periods: 5,
        feesTaken: 2,
        periodsLeft: 3,
        paidUntil: NOW + 86_400,
        running: true,
        untilLedger: UNTIL,
        mayTake: BigInt(3) * FEE,
      },
    });
  });
  assert.deepEqual(asked, [{ name: 'status', args: [ADA] }]);
  await onNetwork(() => xdr.ScVal.scvVoid(), async () => assert.deepEqual(await readStatus(CONTRACT_ID, ADA, ENDPOINTS), { ok: true, pass: null }));
  assert.deepEqual(await readStatus(CONTRACT_ID, 'nobody', ENDPOINTS), { ok: false, reason: 'invalid-address' });
});

test('a pass with any wrong part, or another wallet’s, is an unexpected answer', async () => {
  const wrong = {
    member: [scAddress(ME), text('a wallet')],
    number: [u32(0)],
    periods: [u32(0), u32(PERIODS_MOST + 1), u32(1)],
    fees_taken: [u32(0), u32(6), u32(1)],
    periods_left: [u32(4), u32(2)],
    paid_until: [u32(NOW)],
    running: [u32(1)],
    until_ledger: [u32(0)],
    may_take: [scI128(-1), u32(0)],
  };
  const answers = Object.entries(wrong).flatMap(([name, values]) => values.map((value, at) => [`${name} ${at}`, passAnswer({ [name]: value })]));
  const endedWithMoney = passAnswer({ periods_left: u32(0) });
  await refusesEach(() => readStatus(CONTRACT_ID, ADA, ENDPOINTS), [['a list', list([])], ['ended, yet something to take', endedWithMoney], ...answers]);
});

test('members come newest first, at most twenty, each below the number asked for', async () => {
  const member = (number) => passAnswer({ number: u32(number) });
  const asked = await onNetwork(() => list([member(9), member(4)]), async () => {
    const reading = await readMembers(CONTRACT_ID, 10, ENDPOINTS);
    assert.deepEqual(reading.members.map((pass) => pass.number), [9, 4]);
    assert.equal((await readMembers(CONTRACT_ID, undefined, ENDPOINTS)).ok, true);
  });
  assert.deepEqual(asked.map(({ args }) => args), [[10, MEMBERS_MOST], [0, MEMBERS_MOST]]);
  await onNetwork(() => list([]), async () => assert.deepEqual(await readMembers(CONTRACT_ID, 1, ENDPOINTS), { ok: true, members: [] }));
  const many = Array.from({ length: MEMBERS_MOST + 1 }, (_, at) => member(100 - at));
  await onNetwork(() => list(many.slice(1)), async () => assert.equal((await readMembers(CONTRACT_ID, 0, ENDPOINTS)).members.length, MEMBERS_MOST));
  await refusesEach(() => readMembers(CONTRACT_ID, 10, ENDPOINTS), [
    ['too many', list(many)],
    ['the number asked for itself', list([member(10)])],
    ['the same number twice', list([member(9), member(9)])],
    ['oldest first', list([member(4), member(9)])],
    ['not a list', member(9)],
    ['not a member', list([u32(1)])],
  ]);
  for (const before of [-1, 1.5, 4_294_967_296, '3']) {
    assert.deepEqual(await readMembers(CONTRACT_ID, before, ENDPOINTS), { ok: false, reason: 'invalid-value' });
  }
});

test('the newest members are read in parts, until there are no more or enough were read', async () => {
  const numbered = (count) => ({ args }) => {
    const before = args[0].u32();
    const newest = before === 0 ? count : Math.min(count, before - 1);
    return list(Array.from({ length: Math.min(newest, args[1].u32()) }, (_, at) => passAnswer({ number: u32(newest - at) })));
  };
  for (const [count, most, numbers, parts] of [
    [0, 100, 0, 1],
    [45, 100, 45, 3],
    [40, 100, 40, 3],
    [45, 40, 40, 2],
  ]) {
    const asked = await onNetwork(numbered(count), async () => {
      const { ok, members } = await readNewestMembers(CONTRACT_ID, most, ENDPOINTS);
      assert.deepEqual([ok, members.map(({ number }) => number)], [true, Array.from({ length: numbers }, (_, at) => count - at)]);
    });
    assert.equal(asked.length, parts, `${count} members`);
  }
  // A part that fails is told, never taken for the end of the list.
  const failsLate = (call) => (call.args[0].u32() === 0 ? numbered(45)(call) : scBool(true));
  await onNetwork(failsLate, async () => assert.deepEqual(await readNewestMembers(CONTRACT_ID, 100, ENDPOINTS), UNEXPECTED));
});

test('the question of a door has a yes or a no', async () => {
  for (const member of [true, false]) {
    const asked = await onNetwork(() => scBool(member), async () => assert.deepEqual(await readIsMember(CONTRACT_ID, ADA, ENDPOINTS), { ok: true, member }));
    assert.deepEqual(asked, [{ name: 'is_member', args: [ADA] }]);
  }
  await refusesEach(() => readIsMember(CONTRACT_ID, ADA, ENDPOINTS), [['a number', u32(1)]]);
  assert.deepEqual(await readIsMember(CONTRACT_ID, 'nobody', ENDPOINTS), { ok: false, reason: 'invalid-address' });
});

test('a pass is in one of five states', () => {
  const overview = { ledger: LEDGER, now: NOW };
  const pass = { periods: 5, feesTaken: 2, periodsLeft: 3, running: true, mayTake: FEE, paidUntil: NOW + 500, untilLedger: LEDGER + 100 };
  const nothing = BigInt(0);
  const stateOf = (changed) => passState({ ...pass, ...changed }, overview);
  assert.equal(stateOf({}), 'valid', 'the allowance ends exactly with the paid time');
  assert.equal(stateOf({ untilLedger: LEDGER + 99 }), 'valid-last', 'the allowance ends one ledger before the paid time');
  assert.equal(stateOf({ mayTake: nothing }), 'valid-last');
  assert.equal(stateOf({ periodsLeft: 0, mayTake: nothing }), 'valid-last');
  assert.equal(stateOf({ running: false }), 'due');
  assert.equal(stateOf({ running: false, mayTake: nothing }), 'stopped');
  assert.equal(stateOf({ running: false, periodsLeft: 0, mayTake: nothing }), 'over');
  assert.equal(endedEarly(pass), false);
  assert.equal(endedEarly({ ...pass, periodsLeft: 0 }), true);
  assert.equal(endedEarly({ ...pass, feesTaken: 5, periodsLeft: 0 }), false);
});

test('a ledger is about five seconds, and a join ends seven days after its last period', () => {
  const overview = { ledger: LEDGER, now: NOW, periodDays: 30 };
  assert.equal(timeOfLedger(LEDGER, overview), NOW);
  assert.equal(timeOfLedger(LEDGER + 12, overview), NOW + 60);
  assert.equal(timeOfLedger(LEDGER - 12, overview), NOW - 60);
  assert.equal(joinEnds(5, overview), NOW + 157 * 86_400);
  assert.equal(timeOfLedger(UNTIL, overview), joinEnds(5, overview));
});

/* ---- Changes ---- */

/** The connected wallet on the stand-in network of the press tests; `calls` are the trial runs' calls in order. */
async function inBrowser(check) {
  const calls = [];
  const network = standInNetwork(({ name, args }) => {
    calls.push({ name, args: args.map(scValToNative) });
    return name === 'join_until' ? u32(UNTIL) : xdr.ScVal.scvVoid();
  });
  try {
    browser().openTab();
    await check(network, calls);
  } finally {
    network.restore();
  }
}

test('a join asks for the last ledger, then names exactly that one', async () => {
  await inBrowser(async ({ state }, calls) => {
    const stages = [];
    const end = await joinPass(CONTRACT_ID, ME, 5, (stage) => stages.push(stage));
    assert.equal(end.ok, true);
    assert.deepEqual(calls, [
      { name: 'join_until', args: [5] },
      { name: 'join', args: [ME, 5, UNTIL] },
    ]);
    assert.deepEqual([...new Set(stages)], ['preparing', 'approving', 'sending']);
    assert.equal(state.approvals, 1);
  });
});

test('a collect names the member and is sent by whoever is connected; a leave names the wallet itself', async () => {
  await inBrowser(async ({ state }, calls) => {
    assert.equal((await collectFee(CONTRACT_ID, ME, ADA)).ok, true);
    assert.equal((await leavePass(CONTRACT_ID, ME)).ok, true);
    assert.deepEqual(calls, [
      { name: 'collect', args: [ADA] },
      { name: 'leave', args: [ME] },
    ]);
    assert.deepEqual(state.landed, ['collect', 'leave']);
  });
});

for (const [call, change] of [
  ['join', () => joinPass(CONTRACT_ID, ME, 2)],
  ['collect', () => collectFee(CONTRACT_ID, ME, ADA)],
]) {
  test(`${call}: on a slow network a second press takes no second fee`, async () => {
    await inBrowser(async (network) => {
      network.state.slow = true;
      const first = await change();
      const second = await change();
      assert.deepEqual([first.reason, second.reason], ['still-pending', 'another-change']);
      assert.equal(second.hash, first.hash);
      network.land();
      assert.equal(times(network.state, call), 1);
      assert.equal(network.state.approvals, 1);
    });
  });
}

test('periods the contract would refuse are refused before the network is asked', async () => {
  await inBrowser(async ({ state }, calls) => {
    for (const periods of [0, PERIODS_MOST + 1, 1.5]) {
      assert.deepEqual(await joinPass(CONTRACT_ID, ME, periods), { ok: false, reason: 'invalid-value', hash: null });
    }
    assert.deepEqual(calls, []);
    assert.equal(state.approvals, 0);
  });
});

test('a refusal keeps its number, the contract’s own or the money’s', async () => {
  const changes = [
    ['join', () => joinPass(CONTRACT_ID, ME, 2, undefined, ENDPOINTS)],
    ['collect', () => collectFee(CONTRACT_ID, ME, ADA, undefined, ENDPOINTS)],
    ['leave', () => leavePass(CONTRACT_ID, ME, undefined, ENDPOINTS)],
  ];
  for (const [name, change] of changes) {
    for (const code of [...Object.values(PASS_REFUSALS), ...Object.values(MONEY_REFUSALS)]) {
      const answer = (call) => (call.name === 'join_until' ? u32(UNTIL) : simulationError(`Error(Contract, #${code})`));
      await onNetwork(answer, async () => assert.deepEqual(await change(), { ok: false, reason: 'call-refused', code, hash: null }, `${name} ${code}`));
    }
  }
});

test('a last ledger that is not one stops the join there', async () => {
  for (const [answer, end] of [
    [scBool(true), { ...UNEXPECTED, hash: null }],
    [u32(0), { ...UNEXPECTED, hash: null }],
    [simulationError('Error(Contract, #903)'), { ok: false, reason: 'call-refused', code: 903, hash: null }],
  ]) {
    const asked = await onNetwork(() => answer, async () => assert.deepEqual(await joinPass(CONTRACT_ID, ME, 2, undefined, ENDPOINTS), end));
    assert.deepEqual(asked.map(({ name }) => name), ['join_until']);
  }
});

/** What the network says a `join` needs agreed to: the call, and inside it the money's own `approve`. */
function joinAgreement(args) {
  const entry = sourceAccountSignatureEntry(CONTRACT_ID, 'join', args);
  const allowed = [scAddress(ME), scAddress(CONTRACT_ID), scI128(BigInt(2) * FEE), u32(UNTIL)];
  entry.rootInvocation().subInvocations([sourceAccountSignatureEntry(MONEY, 'approve', allowed).rootInvocation()]);
  return entry;
}

test('the one approval covers the allowance: a join whose sender agrees to both goes to the wallet, and another’s does not', async () => {
  const stagesOf = async (agreement) => {
    const stages = [];
    let end;
    await onNetwork(
      ({ name, args }) => (name === 'join_until' ? u32(UNTIL) : simulationSuccess(xdr.ScVal.scvVoid(), { authEntries: [agreement(args)] })),
      async () => {
        end = await joinPass(CONTRACT_ID, ME, 2, (stage) => stages.push(stage), ENDPOINTS);
      },
    );
    return [end.reason, stages.at(-1)];
  };
  const before = globalThis.window;
  delete globalThis.window;
  // With no wallet in this browser, the approval is the step that ends it: everything before it was in order.
  assert.deepEqual(await stagesOf(joinAgreement), ['wallet-missing', 'approving']);
  const byAnother = (args) => {
    const entry = joinAgreement(args);
    const who = new xdr.SorobanAddressCredentials({
      address: new Address(ADA).toScAddress(),
      nonce: new xdr.Int64(7),
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    });
    entry.credentials(xdr.SorobanCredentials.sorobanCredentialsAddress(who));
    return entry;
  };
  assert.deepEqual(await stagesOf(byAnother), ['needs-another-signature', 'preparing']);
  globalThis.window = before;
});
