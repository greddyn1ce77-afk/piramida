'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { Meta } = require('../server/meta');
const { Admin } = require('../server/admin');
const { ResponsibleGaming } = require('../server/rg');
const { SoloHub } = require('../server/solo');

function setup() {
  const wallet = new Wallet(null);
  const rg = new ResponsibleGaming(wallet);
  wallet.stars.guard = (id) => rg.check(id, 'stars');
  wallet.stars.blocked = (id) => rg.blocked(id, 'stars');
  return { wallet, stars: wallet.stars, rg };
}

test('⭐ balance is separate from the demo chips and starts at zero', () => {
  const { wallet, stars } = setup();
  wallet.get('a');
  assert.equal(stars.balance('a'), 0);
  assert.equal(stars.take('a', 50, 'buy_in'), 0);
  stars.give('a', 120, 'admin');
  assert.equal(stars.balance('a'), 120);
  assert.equal(wallet.balance('a'), 1000);              // demo untouched
  assert.equal(stars.take('a', 500, 'buy_in'), 120);    // can't take more than there is
  assert.equal(stars.balance('a'), 0);
  stars.give('a', 9.9, 'solo_win');
  assert.equal(stars.balance('a'), 9);                  // whole stars only
});

test('⭐ hands do not trigger the demo hooks (no quests, league, XP)', () => {
  const { wallet, stars } = setup();
  let demoHands = 0;
  wallet.onHand = () => { demoHands++; };
  stars.give('a', 100, 'admin');
  stars.recordHand('a', { ts: 1, game: 'seka', ante: 10, delta: 20, won: true });
  assert.equal(demoHands, 0);
  assert.deepEqual(wallet.get('a').sst, { hands: 1, wins: 1, net: 20 });
  assert.equal(wallet.get('a').stats, undefined);
  wallet.recordHand('a', { ts: 1, game: 'seka', ante: 10, delta: 20, won: true });
  assert.equal(demoHands, 1);
});

test('⭐ ledger rows use their own account and reconcile', async () => {
  const rows = [];
  const store = { async init() {}, async loadUsers() { return []; }, async commit(u, l) { rows.push(...l); } };
  const wallet = new Wallet(null, { store, flushMs: 5 });
  await wallet.init();
  wallet.get('a');
  wallet.stars.give('a', 100, 'admin:тест');
  wallet.stars.take('a', 30, 'buy_in');
  wallet.take('a', 10, 'buy_in');
  await wallet.flush();
  const st = rows.filter((r) => r.user_id === 'a#star' || r.id === 'a#star');
  assert.equal(st.length, 2);
  assert.equal(st.reduce((s, r) => s + r.delta, 0), 70);
  assert.equal(st[st.length - 1].after, 70);
  const demo = rows.filter((r) => r.id === 'a');
  assert.equal(demo.reduce((s, r) => s + r.delta, 0), 1000 - 10 + 0);   // opening + take, no ⭐ mixed in
});

test('responsible-gaming counters are kept per currency', () => {
  const { wallet, stars, rg } = setup();
  wallet.get('a');
  stars.give('a', 500, 'admin');
  rg.set('a', { loss: 100 });
  wallet.take('a', 90, 'buy_in');
  assert.equal(rg.state('a', 'demo').usedLoss, 90);
  assert.equal(rg.state('a', 'stars').usedLoss, 0);
  assert.doesNotThrow(() => stars.guard('a'));
  stars.take('a', 150, 'solo_bet');
  assert.throws(() => stars.guard('a'), /ліміт збитків/i);
  assert.equal(rg.blocked('a', 'demo'), false);
});

test('solo hub in ⭐ pays in ⭐ and knows when it is busy', () => {
  const { wallet, stars } = setup();
  wallet.get('a');
  stars.give('a', 1000, 'admin');
  const hub = new SoloHub({ wallet: stars, emit: () => true });
  assert.equal(hub.busy('a'), false);
  const res = hub.plinko('a', { bet: 100, risk: 'low', rows: 8 });
  assert.equal(wallet.balance('a'), 1000);              // demo chips are not used
  assert.equal(stars.balance('a'), 900 + res.payout);
  hub.destroy();
});

test('admin ⭐ adjustment goes through the confirmation and hits only ⭐', () => {
  const wallet = new Wallet(null);
  const meta = new Meta({ wallet });
  const admin = new Admin({ wallet, meta, file: null, adminIds: 'devadm1' });
  wallet.get('tg1');
  const p = admin.prepareAdjust('devadm1', 'tg1', 250, 'тестове поповнення', 'stars');
  assert.equal(p.cur, 'stars');
  assert.equal(p.after, 250);
  const r = admin.confirmAdjust('devadm1', p.token);
  assert.equal(r.cur, 'stars');
  assert.equal(wallet.stars.balance('tg1'), 250);
  assert.equal(wallet.balance('tg1'), 1000);
  assert.equal(admin.player('tg1', false).stars, 250);
});

test('the ⭐ solo hub has its own bet bounds (1–500) and demo keeps 10–5000', () => {
  const { wallet, stars } = setup();
  wallet.get('a');
  stars.give('a', 2000, 'admin');
  const lo = new SoloHub({ wallet: stars, emit: () => true, betMin: 1, betMax: 500 });
  const hi = new SoloHub({ wallet, emit: () => true });
  assert.deepEqual(lo.snapshot('a').bounds, { min: 1, max: 500 });
  assert.deepEqual(hi.snapshot('a').bounds, { min: 10, max: 5000 });
  assert.doesNotThrow(() => lo.plinko('a', { bet: 1, risk: 'low', rows: 8 }));
  assert.throws(() => lo.plinko('b', { bet: 501, risk: 'low', rows: 8 }), /від 1 до 500/);
  assert.throws(() => hi.plinko('c', { bet: 1, risk: 'low', rows: 8 }), /від 10 до 5000/);
  assert.equal(lo.rocket.betMin, 1);
  lo.destroy(); hi.destroy();
});
