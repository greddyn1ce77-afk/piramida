'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RocketRoom } = require('../server/rocket');
const { settle } = require('../server/solo');
const { Wallet } = require('../server/wallet');
const { seedHash } = require('../server/engine');
const crash = require('../server/crash');

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const wallet = new Wallet(null);
  const inbox = new Map();
  const emit = (id, m) => { (inbox.get(id) || inbox.set(id, []).get(id)).push(m); return true; };
  const room = new RocketRoom({ wallet, emit, settle, now: () => Date.now() });
  const evs = (id, ev) => (inbox.get(id) || []).filter((m) => m.ev === ev);
  return { wallet, room, inbox, evs };
}

test('join opens a round with a committed hash and sends the state', (t) => {
  const { room, evs } = setup(t);
  room.join('a', 'Анна');
  const st = evs('a', 'rocketState')[0];
  assert.equal(st.round.phase, 'bet');
  assert.match(st.round.hash, /^[0-9a-f]{64}$/);
  assert.ok(st.round.left > 0 && st.round.left <= 8000);
  assert.deepEqual(st.bounds, { min: 10, max: 5000 });
  room.destroy();
});

test('bets: validated, one per player, closed after the window', (t) => {
  const { room, wallet } = setup(t);
  room.join('a', 'A');
  const before = wallet.balance('a');
  assert.throws(() => room.bet('x', 'X', { bet: 50 }), /Відкрийте гру/);
  assert.throws(() => room.bet('a', 'A', { bet: 5 }), /Ставка/);
  assert.throws(() => room.bet('a', 'A', { bet: 50, auto: 0.5 }), /Авто-вивід/);
  room.bet('a', 'A', { bet: 50 });
  assert.equal(wallet.balance('a'), before - 50);
  assert.throws(() => room.bet('a', 'A', { bet: 50 }), /вже зробили/);
  t.mock.timers.tick(8001);
  assert.equal(room.round.phase, 'fly');
  room.join('b', 'B');
  assert.throws(() => room.bet('b', 'B', { bet: 50 }), /закриті/);
  room.destroy();
});

test('manual cash-out pays bet × multiplier, a late one is refused, the seed is revealed at the crash', (t) => {
  const { room, wallet, evs } = setup(t);
  room.join('a', 'A');
  room.round.c = 5; // fixed crash point for the test
  const before = wallet.balance('a');
  room.bet('a', 'A', { bet: 100 });
  t.mock.timers.tick(8000);              // flight starts
  assert.throws(() => room.cashout('a'), /рано/);
  t.mock.timers.tick(crash.timeFor(2));  // multiplier ≥ 2
  const x = crash.multiplierAt(Date.now() - room.round.startTs);
  assert.ok(x >= 2 && x < 5);
  room.cashout('a');
  const pay = wallet.balance('a') - (before - 100);
  assert.ok(pay === Math.floor(100 * x) || pay === Math.ceil(100 * x), `payout ${pay} for ×${x}`);
  assert.throws(() => room.cashout('a'), /Немає чого забирати/);
  t.mock.timers.tick(crash.timeFor(5.01) + 10);
  const end = evs('a', 'rocketCrash')[0];
  assert.equal(end.round.phase, 'crash');
  assert.equal(end.round.c, 5);
  assert.equal(seedHash(end.round.seed), end.round.hash);
  assert.equal(end.hist[0].c, 5);
  assert.equal(end.bets.find((b) => b.me).x, x);
  room.destroy();
});

test('auto cash-out fires by itself; a bet that never cashes out is lost', (t) => {
  const { room, wallet, evs } = setup(t);
  room.join('a', 'A');
  room.join('b', 'B');
  room.round.c = 3;
  const a0 = wallet.balance('a');
  const b0 = wallet.balance('b');
  room.bet('a', 'A', { bet: 100, auto: 1.5 });
  room.bet('b', 'B', { bet: 100, auto: 4 }); // above the crash point: never reached
  t.mock.timers.tick(8000);
  t.mock.timers.tick(crash.timeFor(1.5) + 5);
  assert.equal(wallet.balance('a'), a0 - 100 + 150);
  assert.equal(wallet.balance('b'), b0 - 100);
  t.mock.timers.tick(crash.timeFor(3.01));
  assert.equal(room.round.phase, 'crash');
  assert.equal(wallet.balance('b'), b0 - 100);
  const bets = evs('b', 'rocketCrash')[0].bets;
  assert.equal(bets.length, 2);
  assert.equal(bets.find((x) => x.me).x, null);
  // history rows exist for both
  assert.equal(wallet.history('a')[0].delta, 50);
  assert.equal(wallet.history('b')[0].delta, -100);
  assert.equal(wallet.history('b')[0].game, 'rocket');
  room.destroy();
});

test('the room sleeps when nobody watches and wakes up on join', (t) => {
  const { room } = setup(t);
  room.join('a', 'A');
  room.round.c = 1.2;
  t.mock.timers.tick(8000);
  t.mock.timers.tick(crash.timeFor(1.21) + 5);
  assert.equal(room.round.phase, 'crash');
  room.leave('a');
  t.mock.timers.tick(3600);
  assert.equal(room.round, null);
  room.join('a', 'A');
  assert.equal(room.round.phase, 'bet');
  assert.equal(room.round.id, 2);
  room.destroy();
});

test('Monte Carlo: always cashing out at ×2 returns about 97%', () => {
  let paid = 0;
  const N = 40000;
  const { newSeed } = require('../server/engine');
  for (let i = 0; i < N; i++) if (crash.crashPoint(newSeed()) >= 2) paid += 2;
  const rtp = paid / N;
  assert.ok(Math.abs(rtp - 0.97) < 0.03, `rtp ${rtp}`);
});
