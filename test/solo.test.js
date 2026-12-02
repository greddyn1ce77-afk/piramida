'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { Wallet } = require('../server/wallet');
const { SoloHub, settle } = require('../server/solo');
const plinko = require('../server/plinko');
const crash = require('../server/crash');
const trade = require('../server/trade');
const { seedHash } = require('../server/engine');

function makeHub(start = 100000) {
  const wallet = new Wallet(null);
  wallet.get('u1').balance = start;
  const out = [];
  const clock = { t: 1_000_000 };
  const hub = new SoloHub({ wallet, emit: (id, m) => { out.push(m); return true; }, now: () => clock.t });
  return { wallet, hub, out, clock };
}

test('plinko: every table returns exactly 97% and is symmetric', () => {
  for (const risk of plinko.RISKS) {
    for (const rows of plinko.ROWS) {
      const t = plinko.table(risk, rows);
      assert.strictEqual(t.length, rows + 1);
      assert.ok(Math.abs(plinko.expectedReturn(risk, rows) - 0.97) < 0.0003, `${risk}/${rows}`);
      t.forEach((v, i) => assert.strictEqual(v, t[rows - i]));
      assert.ok(Math.max(...t) <= plinko.MAX_MULT);
    }
  }
});

test('plinko: monte carlo return ≈ 97% and path matches the seed', () => {
  let sum = 0;
  const n = 100000;
  for (let i = 0; i < n; i++) {
    const { bin, path } = plinko.drop('seed' + i, 10);
    assert.strictEqual(bin, path.reduce((a, b) => a + b, 0));
    sum += plinko.table('mid', 10)[bin];
  }
  assert.ok(Math.abs(sum / n - 0.97) < 0.02, String(sum / n));
});

test('settle: stochastic rounding is unbiased', () => {
  let sum = 0;
  const n = 40000;
  for (let i = 0; i < n; i++) sum += settle(10.37, 's' + i);
  assert.ok(Math.abs(sum / n - 10.37) < 0.02, String(sum / n));
  assert.strictEqual(settle(12, 'x'), 12);
});

test('crash: P(crash >= m) = 0.97 / m', () => {
  const n = 200000;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push(crash.crashPoint('c' + i));
  for (const m of [1.01, 1.5, 2, 5, 10, 50]) {
    const p = pts.filter((c) => c >= m).length / n;
    const want = 0.97 / m;
    assert.ok(Math.abs(p - want) < 4 * Math.sqrt(want * (1 - want) / n) + 0.0005, `m=${m} got ${p} want ${want}`);
  }
  assert.ok(pts.every((c) => c >= 1 && c <= crash.MAX_CRASH));
});

test('crash: multiplier curve and its inverse agree', () => {
  assert.strictEqual(crash.multiplierAt(0), 1);
  for (const m of [1.01, 1.5, 2, 10, 100, 999.99]) {
    const t = crash.timeFor(m);
    assert.ok(crash.multiplierAt(t) >= m);
    assert.ok(crash.multiplierAt(t - 1) < m);
  }
});

test('trade: lattice liquidation is exact for every leverage and the value is a martingale', () => {
  for (const lev of trade.LEVERAGES) {
    const n = trade.liqTicks(lev);
    assert.ok(Number.isInteger(n) && n > 0);
    assert.strictEqual(trade.value(1000, 1, lev, -n), 0);
    assert.strictEqual(trade.value(1000, -1, lev, n), 0);
    assert.ok(Math.abs(trade.value(1000, 1, lev, 0) - 970) < 1e-9);
  }
  // random closing rules (time limit, take profit, early exit) always return 97% on average
  for (const lev of [5, 25]) {
    let sum = 0;
    const runs = 40000;
    for (let i = 0; i < runs; i++) {
      const w = trade.walks('t' + lev + '_' + i, 200, 0).future;
      const dir = i % 2 ? 1 : -1;
      const stopAt = 20 + (i % 150);
      const tp = i % 3 === 0 ? 1.3 : 1e9;
      let k = 0, v = 0;
      for (let s = 0; s < stopAt; s++) {
        k += w[s];
        v = trade.value(1000, dir, lev, k);
        if (v <= 0 || v >= tp * 1000) break;
      }
      sum += v;
    }
    assert.ok(Math.abs(sum / runs / 1000 - 0.97) < 0.012, `lev ${lev}: ${sum / runs / 1000}`);
  }
});

test('hub: plinko round moves chips, records history and reveals a matching seed', () => {
  const { wallet, hub, out } = makeHub(1000);
  const commit = hub.snapshot('u1').commits.plinko;
  const r = hub.plinko('u1', { bet: 100, risk: 'mid', rows: 12 });
  assert.strictEqual(r.hash, commit);
  assert.strictEqual(seedHash(r.seed), r.hash);
  assert.deepStrictEqual(plinko.drop(r.seed, 12).path, r.path);
  assert.strictEqual(wallet.balance('u1'), 1000 - 100 + r.payout);
  assert.strictEqual(r.balance, wallet.balance('u1'));
  assert.ok(Math.abs(r.payout - 100 * r.mult) < 1);
  assert.strictEqual(wallet.history('u1').length, 1);
  assert.strictEqual(wallet.history('u1')[0].delta, r.payout - 100);
  assert.notStrictEqual(r.nextHash, r.hash);
  assert.strictEqual(out.length, 1);
});

test('hub: bet validation and rate limit', () => {
  const { hub, clock } = makeHub(500);
  assert.throws(() => hub.plinko('u1', { bet: 9, risk: 'low', rows: 8 }), /Ставка/);
  assert.throws(() => hub.plinko('u1', { bet: 6000, risk: 'low', rows: 8 }), /Ставка/);
  assert.throws(() => hub.plinko('u1', { bet: 10.5, risk: 'low', rows: 8 }), /Ставка/);
  assert.throws(() => hub.plinko('u1', { bet: 600, risk: 'low', rows: 8 }), /Недостатньо/);
  assert.throws(() => hub.plinko('u1', { bet: 10, risk: 'x', rows: 8 }), /Plinko/);
  assert.throws(() => hub.plinko('u1', { bet: 10, risk: 'low', rows: 20 }), /Plinko/);
  hub.plinko('u1', { bet: 10, risk: 'low', rows: 8 });
  assert.throws(() => hub.plinko('u1', { bet: 10, risk: 'low', rows: 8 }), /швидко/);
  clock.t += 200;
  hub.plinko('u1', { bet: 10, risk: 'low', rows: 8 });
  hub.destroy();
});

function seedWithCrash(pred) {
  for (let i = 0; i < 100000; i++) { const s = 'find' + i; if (pred(crash.crashPoint(s))) return s; }
  throw new Error('no seed');
}

test('hub: crash — cash out in time pays bet × multiplier, too early is refused', () => {
  const { wallet, hub, out, clock } = makeHub(1000);
  const u = hub._u('u1');
  u.seeds.crash = { seed: seedWithCrash((c) => c >= 50), hash: 'h' };
  hub.crashStart('u1', { bet: 100 });
  assert.strictEqual(wallet.balance('u1'), 900);
  assert.throws(() => hub.crashStart('u1', { bet: 100 }), /триває/);
  assert.throws(() => hub.crashCashout('u1'), /рано/);
  clock.t += 5000; // exp(0.6) ≈ 1.82
  hub.crashCashout('u1');
  const end = out.find((m) => m.ev === 'crashEnd');
  assert.strictEqual(end.cashed, crash.multiplierAt(5000));
  assert.ok(Math.abs(end.payout - 100 * end.cashed) < 1);
  assert.strictEqual(wallet.balance('u1'), 900 + end.payout);
  assert.throws(() => hub.crashCashout('u1'), /Немає/);
  hub.destroy();
});

test('hub: crash — cashing out after the crash point loses the bet', () => {
  const { wallet, hub, out, clock } = makeHub(1000);
  const u = hub._u('u1');
  u.seeds.crash = { seed: seedWithCrash((c) => c >= 1.02 && c <= 1.1), hash: 'h' };
  hub.crashStart('u1', { bet: 100 });
  clock.t += 10000;
  hub.crashCashout('u1');
  const end = out.find((m) => m.ev === 'crashEnd');
  assert.strictEqual(end.cashed, null);
  assert.strictEqual(end.payout, 0);
  assert.strictEqual(wallet.balance('u1'), 900);
  assert.strictEqual(wallet.history('u1')[0].delta, -100);
  hub.destroy();
});

test('hub: crash — auto cash-out validation', () => {
  const { hub } = makeHub(1000);
  assert.throws(() => hub.crashStart('u1', { bet: 100, auto: 1.0 }), /Авто/);
  assert.throws(() => hub.crashStart('u1', { bet: 100, auto: 5000 }), /Авто/);
  hub.destroy();
});

test('hub: crash — an auto cash-out below the crash point is paid by the timer', async () => {
  const { wallet, hub, out } = makeHub(1000);
  hub._u('u1').seeds.crash = { seed: seedWithCrash((c) => c >= 20), hash: 'h' };
  hub.crashStart('u1', { bet: 100, auto: 1.05 });
  await new Promise((r) => setTimeout(r, crash.timeFor(1.05) + 150));
  const end = out.find((m) => m.ev === 'crashEnd');
  assert.ok(end, 'round ended by itself');
  assert.strictEqual(end.cashed, 1.05);
  assert.ok(end.payout === 105 || end.payout === 106 || end.payout === 104);
  assert.strictEqual(wallet.balance('u1'), 900 + end.payout);
  hub.destroy();
});

test('hub: trade — liquidation pays nothing, manual close pays the value', () => {
  const { wallet, hub, out } = makeHub(10000);
  // find a seed whose first ticks go against an "up" position
  let seed = null;
  for (let i = 0; i < 1000 && !seed; i++) {
    const s = 'tr' + i;
    const f = trade.walks(s).future;
    let k = 0, hit = false;
    for (let j = 0; j < 80; j++) { k += f[j]; if (k <= -trade.liqTicks(100)) { hit = true; break; } }
    if (hit) seed = s;
  }
  assert.ok(seed);
  hub._u('u1').seeds.trade = { seed, hash: 'h' };
  hub.tradeStart('u1', { bet: 200, dir: 1, lev: 100 });
  assert.strictEqual(wallet.balance('u1'), 9800);
  assert.throws(() => hub.tradeStart('u1', { bet: 200, dir: 1, lev: 100 }), /відкрита/);
  for (let i = 0; i < 100 && hub._u('u1').trade; i++) hub._tradeTick('u1');
  const end = out.find((m) => m.ev === 'tradeEnd');
  assert.strictEqual(end.reason, 'liquidated');
  assert.strictEqual(end.payout, 0);
  assert.strictEqual(wallet.balance('u1'), 9800);

  hub._u('u1').seeds.trade = { seed: 'calm', hash: 'h' };
  hub.tradeStart('u1', { bet: 200, dir: -1, lev: 2 });
  for (let i = 0; i < 10; i++) hub._tradeTick('u1');
  const view = hub.snapshot('u1').trade;
  assert.strictEqual(view.ks.length, 10);
  hub.tradeClose('u1');
  const end2 = out.filter((m) => m.ev === 'tradeEnd')[1];
  assert.strictEqual(end2.reason, 'manual');
  const want = trade.value(200, -1, 2, end2.k);
  assert.ok(Math.abs(end2.payout - want) < 1);
  assert.strictEqual(wallet.balance('u1'), 9800 - 200 + end2.payout);
  hub.destroy();
});

test('hub: trade — validation', () => {
  const { hub } = makeHub(1000);
  assert.throws(() => hub.tradeStart('u1', { bet: 100, dir: 0, lev: 10 }), /Вгору/);
  assert.throws(() => hub.tradeStart('u1', { bet: 100, dir: 1, lev: 7 }), /плече/);
  assert.throws(() => hub.tradeStart('u1', { bet: 100, dir: 1, lev: 10, tp: 1.0 }), /Авто/);
  hub.destroy();
});

test('hub: chips are conserved over a long random session', () => {
  const { wallet, hub, out, clock } = makeHub(1_000_000);
  const start = wallet.balance('u1');
  let bets = 0, paid = 0;
  for (let i = 0; i < 300; i++) {
    clock.t += 200;
    const bet = 10 + (i % 7) * 10;
    try {
      hub.plinko('u1', { bet, risk: plinko.RISKS[i % 3], rows: plinko.ROWS[i % 9] });
      bets += bet;
    } catch { /* rate limit etc. */ }
  }
  for (const m of out) if (m.ev === 'plinko') paid += m.payout;
  assert.strictEqual(wallet.balance('u1'), start - bets + paid);
  assert.strictEqual(wallet.stats('u1').hands, out.length);
  hub.destroy();
});
