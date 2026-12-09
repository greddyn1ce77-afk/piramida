'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { Wallet } = require('../server/wallet');
const { SoloHub, IDLE_MS } = require('../server/solo');
const pit = require('../server/pit');
const { seedHash } = require('../server/engine');

function makeHub(start = 1_000_000) {
  const wallet = new Wallet(null);
  wallet.get('u1').balance = start;
  const out = [];
  const clock = { t: 1_000_000 };
  const hub = new SoloHub({ wallet, emit: (id, m) => { out.push(m); return true; }, now: () => clock.t });
  return { wallet, hub, out, clock };
}
const tick = (clock) => { clock.t += 200; };

test('dice: win chance × multiplier = 97% for every chance; roll follows the seed', () => {
  for (const n of [100, 250, 1000, 4950, 5000, 9500]) {
    assert.ok(Math.abs((n / pit.DICE.N) * pit.diceMult(n) - 0.97) < 1e-12);
  }
  assert.strictEqual(pit.diceN(0.5), null);
  assert.strictEqual(pit.diceN(95.01), null);
  assert.strictEqual(pit.diceN(49.5), 4950);
  // over and under with the same chance are mirror images
  let under = 0, over = 0;
  const N = 60000;
  for (let i = 0; i < N; i++) {
    const roll = pit.diceRoll('d' + i);
    assert.ok(roll >= 0 && roll < 10000);
    if (pit.diceWins(roll, false, 2500)) under++;
    if (pit.diceWins(roll, true, 2500)) over++;
  }
  assert.ok(Math.abs(under / N - 0.25) < 0.01 && Math.abs(over / N - 0.25) < 0.01);
});

test('mines: payout × survival is constant (97%) for every mine count and any stop', () => {
  for (let count = 1; count <= 24; count++) {
    for (let k = 1; k <= 25 - count; k++) {
      assert.ok(Math.abs(pit.minesMult(count, k) * pit.minesSurvival(count, k) - 0.97) < 1e-9, `${count}/${k}`);
    }
  }
  assert.strictEqual(pit.minesMult(3, 0), 1);
});

test('mines: layout has the right number of distinct mines and is deterministic', () => {
  for (let count = 1; count <= 24; count++) {
    const a = pit.minesLayout('seed' + count, count);
    assert.strictEqual(a.length, count);
    assert.strictEqual(new Set(a).size, count);
    assert.ok(a.every((c) => c >= 0 && c < 25));
    assert.deepStrictEqual(a, pit.minesLayout('seed' + count, count));
  }
  // monte carlo: the chance that the first cell is safe is (25 - count) / 25
  let safe = 0;
  const N = 40000;
  for (let i = 0; i < N; i++) if (!pit.minesLayout('m' + i, 5).includes(12)) safe++;
  assert.ok(Math.abs(safe / N - 20 / 25) < 0.01);
});

test('hi-lo: every choice has multiplier 1/p, so any strategy returns 97%', () => {
  for (let rank = 1; rank <= 13; rank++) {
    const p = pit.hiloChance(rank, 'hi') + pit.hiloChance(rank, 'lo') + pit.hiloChance(rank, 'eq');
    assert.ok(Math.abs(p - 1) < 1e-12, `rank ${rank}`);
  }
  assert.strictEqual(pit.hiloChance(13, 'hi'), 0);
  assert.strictEqual(pit.hiloChance(1, 'lo'), 0);
  // monte carlo: always bet on the likelier side, cash out after 2 wins
  let total = 0, runs = 40000;
  for (let i = 0; i < runs; i++) {
    const cards = pit.hiloCards('h' + i);
    let idx = 0, surv = 1, ok = true;
    for (let step = 0; step < 2; step++) {
      const r = cards[idx].rank;
      const dir = pit.hiloChance(r, 'hi') >= pit.hiloChance(r, 'lo') ? 'hi' : 'lo';
      const p = pit.hiloChance(r, dir);
      if (!pit.hiloWins(r, cards[idx + 1].rank, dir)) { ok = false; break; }
      idx++; surv *= p;
    }
    if (ok) total += 0.97 / surv;
  }
  assert.ok(Math.abs(total / runs - 0.97) < 0.03, String(total / runs));
});

test('tower: payout × survival is constant, layouts have the right bombs per row', () => {
  for (const diff of Object.keys(pit.TOWER.DIFFS)) {
    const { w, b } = pit.TOWER.DIFFS[diff];
    for (let k = 1; k <= pit.TOWER.ROWS; k++) {
      assert.ok(Math.abs(pit.towerMult(diff, k) * Math.pow(pit.towerP(diff), k) - 0.97) < 1e-9);
    }
    const rows = pit.towerLayout('t-' + diff, diff);
    assert.strictEqual(rows.length, pit.TOWER.ROWS);
    for (const r of rows) { assert.strictEqual(r.length, b); assert.ok(r.every((c) => c >= 0 && c < w)); assert.strictEqual(new Set(r).size, b); }
  }
});

test('roulette: classic European returns 36/37 for every kind of bet', () => {
  const kinds = [
    { type: 'num', value: 17 }, { type: 'red' }, { type: 'black' }, { type: 'odd' }, { type: 'even' }, { type: 'low' }, { type: 'high' },
    { type: 'dozen', value: 1 }, { type: 'dozen', value: 2 }, { type: 'dozen', value: 3 },
    { type: 'col', value: 1 }, { type: 'col', value: 2 }, { type: 'col', value: 3 },
  ];
  for (const k of kinds) {
    let sum = 0;
    for (let n = 0; n <= 36; n++) sum += pit.roulettePayout([{ ...k, amount: 100 }], n);
    assert.strictEqual(sum, 3600, JSON.stringify(k)); // 100 × 36 / 37 × 37 = 3600
  }
  assert.strictEqual(pit.RED.size, 18);
  assert.strictEqual(pit.roulettePayout([{ type: 'red', amount: 10 }], 0), 0);
  assert.throws(() => pit.rouletteBets([{ type: 'num', value: 37, amount: 10 }], 10, 5000));
  assert.throws(() => pit.rouletteBets([{ type: 'red', amount: 6000 }], 10, 5000));
  assert.throws(() => pit.rouletteBets([], 10, 5000));
  assert.throws(() => pit.rouletteBets([{ type: 'nope', amount: 10 }], 10, 5000));
});

test('keno: every paytable returns 97% (±0.03%) and never pays less for more hits', () => {
  for (let k = 1; k <= pit.KENO.MAX_PICKS; k++) {
    const t = pit.KENO_TABLES[k];
    assert.strictEqual(t.length, k + 1);
    assert.ok(Math.abs(pit.kenoExpected(k) - 0.97) < 0.0003, `k=${k}: ${pit.kenoExpected(k)}`);
    assert.ok(Math.max(...t) <= pit.MAX_MULT);
    for (let h = 1; h <= k; h++) assert.ok(t[h] >= t[h - 1], `k=${k} h=${h}`);
    assert.ok(Math.abs(pit.kenoProbs(k).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  }
  const d = pit.kenoDraw('keno-seed');
  assert.strictEqual(d.length, 10);
  assert.strictEqual(new Set(d).size, 10);
  assert.ok(d.every((n) => n >= 1 && n <= 40));
  assert.strictEqual(pit.kenoPicks([1, 1]), null);
  assert.strictEqual(pit.kenoPicks([0]), null);
  assert.strictEqual(pit.kenoPicks([]), null);
  assert.deepStrictEqual(pit.kenoPicks([5, 3]), [3, 5]);
});

test('keno: monte carlo hits match the hypergeometric distribution', () => {
  const picks = [1, 2, 3, 4, 5];
  const probs = pit.kenoProbs(5);
  const counts = new Array(6).fill(0);
  const N = 40000;
  for (let i = 0; i < N; i++) counts[pit.kenoDraw('k' + i).filter((x) => picks.includes(x)).length]++;
  probs.forEach((p, h) => assert.ok(Math.abs(counts[h] / N - p) < 0.012, `hits ${h}`));
});

test('wheel: every risk returns exactly 97%', () => {
  for (const risk of Object.keys(pit.WHEEL.RISKS)) {
    assert.strictEqual(pit.WHEEL_LAYOUTS[risk].length, pit.WHEEL.N);
    assert.ok(Math.abs(pit.wheelExpected(risk) - 0.97) < 1e-9, risk);
  }
});

// ------------------------------------------------------------------ hub flows

test('hub: dice round is provably fair and pays the exact multiplier', () => {
  const { hub, wallet, out, clock } = makeHub();
  const commit = hub.snapshot('u1').commits.dice;
  const before = wallet.balance('u1');
  const m = hub.diceBet('u1', { bet: 100, chance: 50, over: false });
  assert.strictEqual(seedHash(m.seed), commit);
  assert.strictEqual(m.hash, commit);
  assert.strictEqual(m.roll, pit.diceRoll(m.seed));
  assert.strictEqual(m.win, m.roll < 5000);
  if (m.win) assert.ok(m.payout === 194);
  else assert.strictEqual(m.payout, 0);
  assert.strictEqual(wallet.balance('u1'), before - 100 + m.payout);
  assert.strictEqual(out.at(-1).ev, 'pit');
  assert.notStrictEqual(m.nextHash, commit);
  assert.throws(() => hub.diceBet('u1', { bet: 100, chance: 50, over: true }), /швидко/);
  tick(clock);
  assert.throws(() => hub.diceBet('u1', { bet: 5, chance: 50 }), /Ставка/);
  assert.throws(() => hub.diceBet('u1', { bet: 100, chance: 99 }), /Шанс/);
});

test('hub: dice, keno, wheel, roulette return ≈ 97% in the long run (house edge intact)', () => {
  const { hub, wallet, clock } = makeHub(1e12);
  const run = (n, fn, per) => {
    const start = wallet.balance('u1');
    for (let i = 0; i < n; i++) { clock.t += 200; fn(i); }
    return 1 + (wallet.balance('u1') - start) / (n * per);
  };
  const dice = run(30000, (i) => hub.diceBet('u1', { bet: 100, chance: 25 + (i % 5) * 10, over: i % 2 === 0 }), 100);
  assert.ok(Math.abs(dice - 0.97) < 0.04, `dice ${dice}`);
  const wheel = run(20000, (i) => hub.wheelBet('u1', { bet: 100, risk: ['low', 'mid', 'high'][i % 3] }), 100);
  assert.ok(Math.abs(wheel - 0.97) < 0.06, `wheel ${wheel}`);
  const keno = run(20000, (i) => hub.kenoBet('u1', { bet: 100, picks: [1 + (i % 5), 10, 20, 30] }), 100);
  assert.ok(Math.abs(keno - 0.97) < 0.07, `keno ${keno}`);
  const roul = run(20000, (i) => hub.rouletteBet('u1', { bets: [{ type: 'red', amount: 50 }, { type: 'num', value: i % 37, amount: 50 }] }), 100);
  assert.ok(Math.abs(roul - 36 / 37) < 0.06, `roulette ${roul}`);
});

test('hub: mines — pick, cash out, bust and refund flows', () => {
  const { hub, wallet, out } = makeHub();
  const start = wallet.balance('u1');
  hub.ladderStart('u1', 'mines', { bet: 100, count: 3 });
  assert.strictEqual(wallet.balance('u1'), start - 100);
  assert.throws(() => hub.ladderStart('u1', 'mines', { bet: 100, count: 3 }), /триває/);
  const s = hub._u('u1').mines;
  const safe = [...Array(25).keys()].filter((c) => !s.layout.includes(c));
  hub.ladderPick('u1', 'mines', { cell: safe[0] });
  assert.strictEqual(out.at(-1).kind, 'step');
  assert.strictEqual(out.at(-1).k, 1);
  assert.throws(() => hub.ladderPick('u1', 'mines', { cell: safe[0] }), /Невірна/);
  const end = hub.ladderEnd('u1', 'mines', 'cashout');
  assert.strictEqual(seedHash(end.seed), end.hash);
  assert.deepStrictEqual(end.mines, s.layout);
  const want = 100 * pit.minesMult(3, 1);
  assert.ok(end.payout === Math.floor(want) || end.payout === Math.floor(want) + 1);
  assert.strictEqual(wallet.balance('u1'), start - 100 + end.payout);

  // bust
  hub.ladderStart('u1', 'mines', { bet: 100, count: 24 });
  const s2 = hub._u('u1').mines;
  const safe2 = [...Array(25).keys()].find((c) => !s2.layout.includes(c));
  const bomb = s2.layout[0];
  hub.ladderPick('u1', 'mines', { cell: bomb });
  assert.strictEqual(out.at(-1).bust, true);
  assert.strictEqual(out.at(-1).payout, 0);
  assert.ok(typeof safe2 === 'number');
  assert.strictEqual(hub._u('u1').mines, null);

  // leaving before the first pick refunds the bet
  const mid = wallet.balance('u1');
  hub.ladderStart('u1', 'mines', { bet: 200, count: 5 });
  hub.ladderEnd('u1', 'mines', 'cashout');
  assert.strictEqual(wallet.balance('u1'), mid);

  // all safe cells open → automatic payout
  hub.ladderStart('u1', 'mines', { bet: 100, count: 24 });
  const s3 = hub._u('u1').mines;
  hub.ladderPick('u1', 'mines', { cell: [...Array(25).keys()].find((c) => !s3.layout.includes(c)) });
  assert.strictEqual(out.at(-1).kind, 'end');
  assert.strictEqual(out.at(-1).reason, 'max');
  assert.ok(out.at(-1).payout >= 2300);
});

test('hub: hi-lo flow — guesses follow the committed cards', () => {
  const { hub, wallet, out } = makeHub();
  hub.ladderStart('u1', 'hilo', { bet: 100 });
  const s = hub._u('u1').hilo;
  const first = out.at(-1);
  assert.strictEqual(first.kind, 'start');
  assert.deepStrictEqual(first.trail, [s.cards[0]]);
  assert.ok(first.chances.hi >= 0);
  // choose the best option for the current card and compare with what the cards say
  const r = s.cards[0].rank;
  const dir = pit.hiloChance(r, 'hi') >= pit.hiloChance(r, 'lo') ? 'hi' : 'lo';
  const win = pit.hiloWins(r, s.cards[1].rank, dir);
  hub.hiloGuess('u1', { dir });
  const ev = out.at(-1);
  if (win) {
    assert.strictEqual(ev.kind, 'step');
    assert.deepStrictEqual(ev.card, s.cards[1]);
    assert.ok(Math.abs(ev.mult - round2(0.97 / pit.hiloChance(r, dir))) < 0.011);
    hub.hiloSkip('u1');
    assert.strictEqual(out.at(-1).kind, 'skip');
    const end = hub.ladderEnd('u1', 'hilo', 'cashout');
    assert.strictEqual(seedHash(end.seed), end.hash);
    assert.ok(end.payout > 0);
  } else {
    assert.strictEqual(ev.kind, 'end');
    assert.strictEqual(ev.payout, 0);
    assert.ok(ev.bust);
  }
  assert.strictEqual(hub._u('u1').hilo, null);
  assert.throws(() => hub.hiloGuess('u1', { dir: 'hi' }), /Немає/);
  // impossible choices are refused
  hub.ladderStart('u1', 'hilo', { bet: 100 });
  const s2 = hub._u('u1').hilo;
  s2.cards[0] = { rank: 13, suit: 0 };
  assert.throws(() => hub.hiloGuess('u1', { dir: 'hi' }), /неможливий/);
  assert.throws(() => hub.hiloGuess('u1', { dir: 'x' }), /Невірний/);
  for (let i = 0; i < pit.HILO.MAX_SKIPS; i++) hub.hiloSkip('u1');
  assert.throws(() => hub.hiloSkip('u1'), /Пропусків/);
  assert.ok(wallet.balance('u1') > 0);
});

test('hub: tower flow and layouts', () => {
  const { hub, wallet, out } = makeHub();
  hub.ladderStart('u1', 'tower', { bet: 100, diff: 'hard' });
  const s = hub._u('u1').tower;
  const safeCol = (row) => [0, 1].find((c) => !s.layout[row].includes(c));
  hub.ladderPick('u1', 'tower', { cell: safeCol(0) });
  assert.strictEqual(out.at(-1).kind, 'step');
  assert.strictEqual(out.at(-1).mult, 1.94);
  hub.ladderPick('u1', 'tower', { cell: safeCol(1) });
  assert.strictEqual(out.at(-1).mult, 3.88);
  const end = hub.ladderEnd('u1', 'tower', 'cashout');
  assert.strictEqual(end.layout.length, 9);
  assert.strictEqual(end.payout, 388);
  assert.ok(wallet.balance('u1') > 0);
  assert.throws(() => hub.ladderStart('u1', 'tower', { bet: 100, diff: 'nope' }), /складність/);
  assert.throws(() => hub.ladderPick('u1', 'tower', { cell: 0 }), /Немає/);
  // bust on a bomb
  hub.ladderStart('u1', 'tower', { bet: 100, diff: 'easy' });
  const s2 = hub._u('u1').tower;
  hub.ladderPick('u1', 'tower', { cell: s2.layout[0][0] });
  assert.strictEqual(out.at(-1).bust, true);
});

test('hub: an abandoned ladder game cashes out by itself', async () => {
  const { hub, wallet } = makeHub();
  const orig = global.setTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
  try {
    hub.ladderStart('u1', 'tower', { bet: 100, diff: 'hard' });
    const s = hub._u('u1').tower;
    hub.ladderPick('u1', 'tower', { cell: [0, 1].find((c) => !s.layout[0].includes(c)) });
    const before = wallet.balance('u1');
    const t = timers.filter((x) => x.ms === IDLE_MS).at(-1);
    assert.ok(t);
    t.fn();
    assert.strictEqual(hub._u('u1').tower, null);
    assert.ok(wallet.balance('u1') >= before + 194);
  } finally { global.setTimeout = orig; }
});

test('hub: snapshot restores a running ladder game without leaking the layout', () => {
  const { hub } = makeHub();
  hub.ladderStart('u1', 'mines', { bet: 100, count: 4 });
  const snap = hub.snapshot('u1');
  assert.strictEqual(snap.ladders.mines.count, 4);
  assert.ok(!JSON.stringify(snap.ladders).includes('layout'));
  assert.strictEqual(snap.ladders.mines.hash, hub._u('u1').mines.hash); // the running round's committed hash
  assert.notStrictEqual(snap.commits.mines, snap.ladders.mines.hash);   // commits[] is the NEXT round
  assert.ok(snap.pit.keno.tables[3]);
  hub.release('u1');
  assert.ok(hub.users.has('u1')); // an open round keeps the state alive
  hub.ladderEnd('u1', 'mines', 'cashout');
  hub.release('u1');
  assert.ok(!hub.users.has('u1'));
});

test('hub: chips are conserved across random games (fuzz)', () => {
  const { hub, wallet, clock } = makeHub(5_000_000);
  const total = wallet.balance('u1');
  let net = 0;
  for (let i = 0; i < 400; i++) {
    clock.t += 200;
    try {
      const m = [
        () => hub.diceBet('u1', { bet: 50, chance: 33, over: true }),
        () => hub.wheelBet('u1', { bet: 50, risk: 'mid' }),
        () => hub.kenoBet('u1', { bet: 50, picks: [3, 9, 27] }),
        () => hub.rouletteBet('u1', { bets: [{ type: 'dozen', value: 2, amount: 50 }] }),
      ][i % 4]();
      net += m.payout - m.bet;
    } catch (e) { assert.fail(e.message); }
  }
  assert.strictEqual(wallet.balance('u1'), total + net);
});

function round2(x) { return Math.round(x * 100) / 100; }

// ------------------------------------------------------------------ baccarat

// exact probabilities over the 8-deck shoe: replay the rules on every possible sequence of draws
function baccaratExact() {
  const counts = new Array(14).fill(32);   // ranks 1..13
  const total = 416;
  const res = { player: 0, banker: 0, tie: 0 };
  const NEED = Symbol('need');
  function explore(prefix, prob, left, n) {
    let k = 0;
    let out;
    try {
      out = pit.baccaratPlay(() => { if (k >= prefix.length) throw NEED; return prefix[k++]; });
    } catch (e) { if (e !== NEED) throw e; out = null; }
    if (out) { res[out.outcome] += prob; return; }
    for (let r = 1; r <= 13; r++) {
      if (!left[r]) continue;
      const p = left[r] / n;
      left[r]--;
      explore([...prefix, r], prob * p, left, n - 1);
      left[r]++;
    }
  }
  explore([], 1, counts, total);
  return res;
}

test('baccarat: exact 8-deck probabilities match the known ones and the paytable returns ≈ 97%', () => {
  const p = baccaratExact();
  assert.ok(Math.abs(p.player + p.banker + p.tie - 1) < 1e-9);
  assert.ok(Math.abs(p.player - 0.446247) < 2e-5, `player ${p.player}`);
  assert.ok(Math.abs(p.banker - 0.458597) < 2e-5, `banker ${p.banker}`);
  assert.ok(Math.abs(p.tie - 0.095156) < 2e-5, `tie ${p.tie}`);
  const M = pit.BACCARAT.MULT;
  const rtp = (side) => ['player', 'banker', 'tie'].reduce((a, o) => a + p[o] * pit.baccaratMult(side, o), 0);
  for (const side of ['player', 'banker', 'tie']) assert.ok(Math.abs(rtp(side) - 0.97) < 0.0015, `${side}: ${rtp(side)}`);
  assert.ok(M.tie > M.player && M.player > M.banker);
});

test('baccarat: third-card rules and naturals', () => {
  const play = (...ranks) => { let i = 0; return pit.baccaratPlay(() => ranks[i++]); };
  // order of draws: P1, B1, P2, B2, [P3], [B3]
  let h = play(4, 5, 4, 4);                       // player 8, banker 9 → naturals, nobody draws
  assert.strictEqual(h.player.length + h.banker.length, 4);
  assert.strictEqual(h.outcome, 'banker');
  h = play(2, 3, 2, 3);                           // player 4, banker 6: player draws
  assert.strictEqual(h.player.length, 3);
  h = play(5, 1, 1, 2, 8);                        // player 6 stands; banker 3 draws (≤5) → 3 cards
  assert.strictEqual(h.player.length, 2);
  assert.strictEqual(h.banker.length, 3);
  h = play(1, 3, 2, 10, 8);                       // banker 3 vs player third card 8 → banker stands
  assert.strictEqual(h.banker.length, 2);
  h = play(1, 4, 2, 10, 3);                       // player 3 draws a 3; banker 4 draws on 2–7
  assert.strictEqual(h.banker.length, 3);
  assert.strictEqual(pit.baccVal(13), 0);
  assert.strictEqual(pit.baccVal(1), 1);
});

test('baccarat: hub round is committed, deterministic and settles all three bets', () => {
  const { hub, wallet, clock } = makeHub(1e9);
  const commit = hub.snapshot('u1').commits.baccarat;
  const m = hub.baccaratBet('u1', { bet: 100, side: 'banker' });
  assert.strictEqual(seedHash(m.seed), commit);
  const d = pit.baccaratDeal(m.seed);
  assert.deepStrictEqual(m.player, d.player);
  assert.strictEqual(m.outcome, d.outcome);
  if (m.outcome === 'banker') assert.ok(m.payout === 191 || m.payout === 190 || m.payout === 191);
  else if (m.outcome === 'tie') assert.strictEqual(m.payout, 100);
  else assert.strictEqual(m.payout, 0);
  clock.t += 200;
  assert.throws(() => hub.baccaratBet('u1', { bet: 100, side: 'x' }), /Оберіть/);
  // long run: every side returns ≈ 97%
  for (const side of ['player', 'banker', 'tie']) {
    const start = wallet.balance('u1');
    const n = 30000;
    for (let i = 0; i < n; i++) { clock.t += 200; hub.baccaratBet('u1', { bet: 100, side }); }
    const rtp = 1 + (wallet.balance('u1') - start) / (n * 100);
    assert.ok(Math.abs(rtp - 0.97) < (side === 'tie' ? 0.1 : 0.04), `${side} ${rtp}`);
  }
});

// ------------------------------------------------------------------ slots

test('slots: the paytable returns ≈ 97% (exact), symbol weights add up and the line logic works', () => {
  assert.ok(Math.abs(pit.slotsExpected() - 0.97) < 0.0005, String(pit.slotsExpected()));
  assert.strictEqual(pit.SLOTS.WEIGHTS.reduce((a, b) => a + b, 0), 100);
  for (const line of pit.SLOTS.LINES) { assert.strictEqual(line.length, 5); assert.ok(line.every((r) => r >= 0 && r <= 2)); }
  // pays grow with the number of symbols and with symbol rarity
  pit.SLOT_PAYS.forEach((p, i) => { assert.ok(p[0] < p[1] && p[1] < p[2]); if (i) assert.ok(p[0] > pit.SLOT_PAYS[i - 1][0]); });
  // evaluation: a full middle row of cherries pays the 5-of-a-kind, nothing else lines up
  const g = [[1, 2, 3, 4, 5], [0, 0, 0, 0, 0], [2, 3, 4, 5, 6]];
  const e = pit.slotsEval(g);
  const mid = e.wins.find((w) => w.line === 0);
  assert.strictEqual(mid.n, 5);
  assert.strictEqual(mid.pay, pit.SLOT_PAYS[0][2]);
  // a break after two symbols pays nothing
  assert.strictEqual(pit.slotsEval([[1, 1, 2, 3, 4], [5, 5, 6, 7, 0], [2, 2, 3, 4, 5]]).wins.length, 0);
  // exactly 3 on a line, the 4th differs
  const e3 = pit.slotsEval([[3, 3, 3, 4, 4], [0, 1, 2, 5, 6], [7, 6, 5, 0, 1]]);
  assert.ok(e3.wins.some((w) => w.line === 1 && w.n === 3));
});

test('slots: monte carlo return matches the exact one; hub round settles and is fair', () => {
  let sum = 0;
  const N = 150000;
  for (let i = 0; i < N; i++) sum += pit.slotsEval(pit.slotsSpin('sl' + i)).mult;
  assert.ok(Math.abs(sum / N - pit.slotsExpected()) < 0.04, String(sum / N));
  const { hub, wallet } = makeHub();
  const commit = hub.snapshot('u1').commits.slots;
  const before = wallet.balance('u1');
  const m = hub.slotsBet('u1', { bet: 100 });
  assert.strictEqual(seedHash(m.seed), commit);
  assert.deepStrictEqual(m.grid, pit.slotsSpin(m.seed));
  assert.strictEqual(wallet.balance('u1'), before - 100 + m.payout);
  if (!m.wins.length) assert.strictEqual(m.payout, 0);
  assert.strictEqual(hub.snapshot('u1').pit.slots.symbols.length, 8);
});
