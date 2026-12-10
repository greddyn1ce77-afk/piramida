'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { Meta, CASE_ITEMS, calendar, REF_BONUS } = require('../server/meta');
const { seedHash, seededRandInt } = require('../server/engine');

const T0 = Date.parse('2026-12-10T09:00:00Z'); // a Thursday, 11:00 in Kyiv
function setup(start = T0) {
  const clock = { t: start };
  const wallet = new Wallet(null);
  const meta = new Meta({ wallet, now: () => clock.t });
  const hand = (id, delta, game = 'slots', ante = 10) => wallet.recordHand(id, { ts: clock.t, game, table: game, ante, delta, won: delta > 0 });
  const q = (id, qid) => meta.quests(id).items.find((i) => i.id === qid);
  return { clock, wallet, meta, hand, q };
}

test('calendar: Kyiv days and weeks roll over at local midnight, week starts on Monday', () => {
  const a = calendar(T0);
  assert.equal(Math.round(a.dayMs / 3600000), 13);                        // 11:00 → 13 h to midnight
  assert.equal(Math.round(a.weekMs / 3600000), 3 * 24 + 13);              // Thursday → 3 full days + 13 h
  assert.equal(calendar(T0 + a.dayMs + 1).day, a.day + 1);
  assert.equal(calendar(T0 + a.weekMs + 1).week, a.week + 7);
});

test('tasks: counters, streaks, claim once, reset next day', () => {
  const { wallet, meta, hand, q, clock } = setup();
  wallet.get('a');
  for (let i = 0; i < 4; i++) hand('a', 5);
  assert.equal(q('a', 'd_warm').state, 'todo');
  assert.equal(q('a', 'd_win').prog, 3);
  assert.equal(q('a', 'd_win').state, 'ready');
  assert.equal(q('a', 'd_streak').state, 'ready');
  hand('a', 5);
  assert.equal(q('a', 'd_warm').state, 'ready');
  const before = wallet.balance('a');
  assert.equal(meta.claimQuest('a', 'd_warm'), 30);
  assert.equal(wallet.balance('a'), before + 30);
  assert.throws(() => meta.claimQuest('a', 'd_warm'), /вже забрано/);
  assert.throws(() => meta.claimQuest('a', 'd_marathon'), /не виконано/);
  assert.throws(() => meta.claimQuest('a', 'nope'), /Невідоме/);
  assert.equal(q('a', 'd_warm').state, 'done');
  clock.t += 14 * 3600000;                                                // next day
  assert.equal(q('a', 'd_warm').state, 'todo');
  assert.equal(q('a', 'd_warm').prog, 0);
  assert.equal(q('a', 'p_first').state, 'ready');                         // permanent ones stay
});

test('tasks: a loss breaks the streak, a push keeps it, weekly counters survive the day change', () => {
  const { wallet, hand, q, clock } = setup();
  wallet.get('a');
  hand('a', 5); hand('a', 5); hand('a', -5); hand('a', 5);
  assert.equal(q('a', 'd_streak').prog, 2);
  hand('a', 0); hand('a', 5); hand('a', 5);
  assert.equal(q('a', 'd_streak').prog, 3);
  clock.t += 24 * 3600000;                                                // still the same week (Fri)
  assert.equal(q('a', 'd_streak').prog, 0);
  assert.ok(q('a', 'w_streak').prog >= 3);
  assert.equal(q('a', 'w_days').prog, 1);
  hand('a', 5);
  assert.equal(q('a', 'w_days').prog, 2);
});

test('tasks: per-game counters, variety, big wins', () => {
  const { wallet, hand, q } = setup();
  wallet.get('a');
  for (let i = 0; i < 20; i++) hand('a', -1, 'slots');
  hand('a', -1, 'crash'); hand('a', -1, 'rocket'); hand('a', 1500, 'poker');
  assert.equal(q('a', 'g_slots').state, 'ready');
  assert.equal(q('a', 'g_rocket').prog, 2);
  assert.equal(q('a', 'g_poker').prog, 1);
  assert.equal(q('a', 'd_mix').prog, 3);                                  // capped at the goal
  assert.equal(q('a', 'w_big').state, 'ready');
});

test('tasks: balance and day-row goals', () => {
  const { wallet, hand, q, clock } = setup();
  wallet.get('a').balance = 6000;
  hand('a', 5);
  assert.equal(q('a', 'p_rich').state, 'ready');
  for (let d = 1; d < 7; d++) { clock.t += 24 * 3600000; hand('a', 5); }
  assert.equal(q('a', 'p_row').prog, 7);
  clock.t += 3 * 24 * 3600000; hand('a', 5);                              // a gap resets the row
  assert.equal(q('a', 'p_row').prog, 1);
});

test('LIVE strip: only big wins, newest first, with the player name', () => {
  const { wallet, hand, meta } = setup();
  wallet.get('a'); wallet.setName('a', 'Анна');
  hand('a', 100); hand('a', 800, 'poker'); hand('a', 2000, 'slots');
  const f = meta.liveFeed();
  assert.equal(f.length, 2);
  assert.deepEqual([f[0].name, f[0].game, f[0].win], ['Анна', 'Слоти', 2000]);
});

test('case: fair roll from the committed seed, once per day, pays out, reveals the seed', () => {
  const { wallet, meta, clock, q } = setup();
  wallet.get('a');
  const st = meta.caseStatus('a');
  assert.equal(st.available, true);
  assert.equal(st.items.length, CASE_ITEMS.length);
  assert.ok(Math.abs(st.items.reduce((s, i) => s + i.chance, 0) - 100) < 0.01);
  const seed = wallet.get('a').case.seed;
  assert.equal(st.hash, seedHash(seed));
  const before = wallet.balance('a');
  const r = meta.caseOpen('a');
  assert.equal(r.seed, seed);
  assert.equal(r.hash, st.hash);
  assert.equal(r.roll, seededRandInt(seed)(10000));
  assert.equal(r.amount, CASE_ITEMS[r.index][0]);
  assert.equal(wallet.balance('a'), before + r.amount);
  assert.throws(() => meta.caseOpen('a'), /уже відкрито/);
  assert.equal(meta.caseStatus('a').available, false);
  assert.notEqual(meta.caseStatus('a').hash, st.hash);                    // next commitment
  assert.equal(q('a', 'd_case').state, 'ready');
  clock.t += 14 * 3600000;
  assert.equal(meta.caseStatus('a').available, true);
});

test('case: payout table matches the weights (lowest and highest rolls)', () => {
  const { wallet, meta } = setup();
  wallet.get('a'); wallet.get('b');
  const m = new Meta({ wallet, rand: (s) => (n) => (s === 'low' ? 0 : n - 1) });
  wallet.get('a').case = { seed: 'low' };
  wallet.get('b').case = { seed: 'high' };
  assert.equal(m.caseOpen('a').amount, 50);
  assert.equal(m.caseOpen('b').amount, 5000);
  assert.ok(meta);
});

test('referrals: attach only for a real other player, once; first hand pays the bonus', () => {
  const { wallet, meta, hand } = setup();
  wallet.get('inv'); wallet.setName('inv', 'Інна');
  wallet.get('kid'); wallet.setName('kid', 'Кіт');
  assert.equal(meta.attach('kid', 'kid'), false);                         // self
  assert.equal(meta.attach('kid', 'ghost'), false);                       // unknown
  assert.equal(meta.attach('kid', 'inv'), true);
  assert.equal(meta.attach('kid', 'inv'), false);                         // only once
  assert.equal(meta.friends('inv').stats.active, 0);
  hand('kid', -10, 'slots', 100);
  const f = meta.friends('inv');
  assert.equal(f.stats.active, 1);
  assert.equal(f.refBalance, REF_BONUS + 1);                                 // 1000 + 1% of 100
  assert.equal(f.kids[0].name, 'Кіт');
  hand('kid', 5, 'slots', 100);
  assert.equal(meta.friends('inv').refBalance, REF_BONUS + 2);
  assert.equal(meta.quests('inv').items.find((i) => i.id === 'f_1').state, 'ready');
});

test('referrals: second level share, claim threshold, fractions stay on the balance', () => {
  const { wallet, meta, hand } = setup();
  for (const id of ['a', 'b', 'c']) wallet.get(id);
  meta.attach('b', 'a'); meta.attach('c', 'b');
  hand('c', -1, 'slots', 1000);                                           // c's first hand: bonus to b, 1% to b, 0.5% to a
  assert.equal(meta.friends('b').refBalance, REF_BONUS + 10);
  assert.equal(meta.friends('a').refBalance, 5);
  assert.equal(meta.friends('a').stats.level2, 1);
  assert.throws(() => meta.claimRef('a'), /Мінімум/);
  const before = wallet.balance('b');
  assert.equal(meta.claimRef('b'), REF_BONUS + 10);
  assert.equal(wallet.balance('b'), before + REF_BONUS + 10);
  assert.equal(meta.friends('b').refBalance, 0);
});
