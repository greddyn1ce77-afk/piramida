'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { League, PRIZES, STREAK, MIN_HANDS } = require('../server/league');

const T0 = Date.parse('2026-12-09T10:00:00Z');       // a Wednesday (Kyiv)
const DAY = 24 * 3600 * 1000;
function setup(extra = {}) {
  const clock = { t: T0 };
  const wallet = new Wallet(null);
  const sent = [];
  const league = new League({ wallet, now: () => clock.t, emit: (id, m) => { sent.push([id, m]); return true; }, ...extra });
  wallet.onHand = (id, e) => league.onHand(id, e);
  const hand = (id, delta, game = 'seka', ante = 10) => wallet.recordHand(id, { ts: clock.t, game, table: game, ante, delta, won: delta > 0 });
  return { clock, wallet, league, hand, sent };
}

test('weekly league: needs 30 hands and a positive result, ordered by net winnings', () => {
  const { wallet, league, hand } = setup();
  for (const id of ['a', 'b', 'c', 'd']) wallet.get(id);
  for (let i = 0; i < MIN_HANDS; i++) { hand('a', 100); hand('b', 50); hand('d', -10); }
  for (let i = 0; i < 10; i++) hand('c', 5000);              // big win but too few hands
  const b = league.board('a');
  assert.deepEqual(b.top.map((r) => r.pos), [1, 2]);
  assert.equal(b.top[0].net, 3000);
  assert.equal(b.top[0].me, true);
  assert.equal(b.me.pos, 1);
  assert.equal(league.board('c').me.eligible, false);
  assert.equal(league.board('c').me.hands, 10);
  assert.equal(league.board('d').me.pos, 0);                 // a loser is not on the board
});

test('league settlement: top 10 get prizes once, new week starts from zero', () => {
  const { clock, wallet, league, hand, sent } = setup();
  for (let p = 1; p <= 12; p++) { wallet.get(`p${p}`); for (let i = 0; i < MIN_HANDS; i++) hand(`p${p}`, p * 10); }
  const before = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i + 1}`, wallet.balance(`p${i + 1}`)]));
  clock.t += 7 * DAY;
  league.board('p1');                                         // any access closes the week
  assert.equal(wallet.balance('p12') - before.p12, PRIZES[0]);
  assert.equal(wallet.balance('p11') - before.p11, PRIZES[1]);
  assert.equal(wallet.balance('p3') - before.p3, PRIZES[9]);  // 10th place
  assert.equal(wallet.balance('p2') - before.p2, 0);          // 11th and below get nothing
  assert.equal(wallet.balance('p1') - before.p1, 0);
  assert.equal(wallet.get('p12').lgNote.pos, 1);
  assert.equal(league.state.last.winners.length, 10);
  assert.ok(sent.some(([id, m]) => id === 'p12' && m.t === 'lgPrize' && m.prize === PRIZES[0]));
  const again = wallet.balance('p12');
  league.board('p12'); clock.t += 1000; league.board('p12');
  assert.equal(wallet.balance('p12'), again);                 // paid only once
  assert.equal(league.board('p12').top.length, 0);            // the new week is empty
  hand('p12', 500);
  assert.equal(wallet.get('p12').lg.net, 500);
});

test('the first hand of a new week cannot wipe last week before it is paid', () => {
  const { clock, wallet, league, hand } = setup();
  wallet.get('a');
  for (let i = 0; i < MIN_HANDS; i++) hand('a', 10);
  const b = wallet.balance('a');
  clock.t += 7 * DAY;
  hand('a', 5);                                               // nobody opened the league screen
  assert.equal(wallet.balance('a'), b + PRIZES[0]);
  assert.equal(wallet.get('a').lg.hands, 1);
});

test('admins and banned players stay out of the league', () => {
  const { wallet, league, hand } = setup({ exclude: (id) => id === 'adm' });
  wallet.get('adm'); wallet.get('x');
  for (let i = 0; i < MIN_HANDS; i++) { hand('adm', 1000); hand('x', 10); }
  assert.deepEqual(league.board('x').top.map((r) => r.name === 'Гравець'), [true]);
  assert.equal(league.board('adm').me.excluded, true);
});

test('login streak: grows daily, skipping a day resets, the 8th day starts a new cycle', () => {
  const { clock, wallet, league } = setup();
  wallet.get('a');
  const b0 = wallet.balance('a');
  assert.equal(league.streak('a').n, 0);
  assert.deepEqual(league.claimStreak('a'), { n: 1, reward: STREAK[0] });
  assert.throws(() => league.claimStreak('a'), /уже отримано/);
  assert.equal(league.streak('a').claimed, true);
  for (let d = 2; d <= 7; d++) { clock.t += DAY; assert.equal(league.claimStreak('a').n, d); }
  assert.equal(wallet.balance('a'), b0 + STREAK.reduce((s, x) => s + x, 0));
  assert.ok(wallet.get('a').ach.done.login_7);
  clock.t += DAY;
  assert.equal(league.streak('a').n, 0);                      // after day 7 the cycle restarts
  assert.equal(league.claimStreak('a').n, 1);
  clock.t += 2 * DAY;                                         // a skipped day
  assert.equal(league.streak('a').n, 0);
  assert.equal(league.claimStreak('a').n, 1);
});

test('achievements unlock from play and are announced once', () => {
  const { wallet, league, hand, sent } = setup();
  wallet.get('a');
  hand('a', 60, 'seka', 10);                                  // first win + a ×6 win
  let a = league.achievements('a');
  assert.ok(a.find((x) => x.id === 'first_win').done);
  assert.ok(!a.find((x) => x.id === 'x10').done);
  hand('a', 90, 'ochko', 10);                                 // ×9 on the ante counts as ×10 of the bet
  a = league.achievements('a');
  assert.ok(a.find((x) => x.id === 'x10').done);
  for (const g of ['bura', 'durak', 'poker', 'plinko']) hand('a', 1, g);
  assert.ok(league.achievements('a').find((x) => x.id === 'explorer').done);   // seka, ochko, bura, durak, poker, plinko
  for (let i = 0; i < 5; i++) hand('a', 10);
  assert.ok(league.achievements('a').find((x) => x.id === 'run_5').done);
  assert.equal(sent.filter(([, m]) => m.t === 'ach' && m.items.some((i) => i.id === 'first_win')).length, 1);
  assert.ok(league.badge('a') >= 1);
  hand('a', -10);
  assert.equal(wallet.get('a').ach.run, 0);
  assert.equal(league.achievements('a').find((x) => x.id === 'hands_100').prog, wallet.get('a').stats.hands);
});
