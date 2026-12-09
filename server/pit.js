// Pure math of the table-style solo games: Mines, Dice, Hi-Lo, Рулетка, Keno, Колесо, Tower, Баккара, Слоти.
// Everything is derived from the round seed (committed as a hash before the bet).
// RTP is 97% everywhere except the roulette, which keeps the classic European 36/37 (97.30%).
//
// «Ladder» games (Mines, Hi-Lo, Tower) all use the same trick: after a survived step the payout is
// RTP / P(survived so far). Then payout × survival probability is constant, so every stopping
// strategy returns exactly RTP on average.
'use strict';
const { seededRandInt } = require('./engine');

const RTP = 0.97;
const MAX_MULT = 1000;     // a ladder auto-cashes-out when the multiplier reaches this

const round2 = (x) => Math.round(x * 100) / 100;

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

// ---------------------------------------------------------------- Dice
const DICE = { N: 10000, MIN_N: 100, MAX_N: 9500 }; // roll 0.00–99.99, chance 1%–95%

function diceN(chance) {
  const n = Math.round(Number(chance) * 100);
  return Number.isInteger(n) && n >= DICE.MIN_N && n <= DICE.MAX_N ? n : null;
}
const diceMult = (n) => (RTP * DICE.N) / n;
const diceRoll = (seed) => seededRandInt(seed + ':dice')(DICE.N);
const diceWins = (roll, over, n) => (over ? roll >= DICE.N - n : roll < n);

// ---------------------------------------------------------------- Mines
const MINES = { CELLS: 25, MIN: 1, MAX: 24 };

function minesLayout(seed, count) {
  const randInt = seededRandInt(seed + ':mines');
  const cells = Array.from({ length: MINES.CELLS }, (_, i) => i);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, count).sort((a, b) => a - b);
}

// P(first k opened cells are all safe)
function minesSurvival(count, k) {
  let p = 1;
  for (let i = 0; i < k; i++) p *= (MINES.CELLS - count - i) / (MINES.CELLS - i);
  return p;
}
const minesMult = (count, k) => (k <= 0 ? 1 : RTP / minesSurvival(count, k));

// ---------------------------------------------------------------- Hi-Lo
const HILO = { MAX_SKIPS: 20, DECK: 200 };
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];

// an endless shoe: every card is an independent draw of rank 1..13 (ace is the lowest)
function hiloCards(seed) {
  const r = seededRandInt(seed + ':hilo');
  const s = seededRandInt(seed + ':hilosuit');
  return Array.from({ length: HILO.DECK }, () => ({ rank: r(13) + 1, suit: s(4) }));
}
function hiloChance(rank, dir) {
  if (dir === 'hi') return (13 - rank) / 13;
  if (dir === 'lo') return (rank - 1) / 13;
  if (dir === 'eq') return 1 / 13;
  return 0;
}
function hiloWins(from, to, dir) {
  return dir === 'hi' ? to > from : dir === 'lo' ? to < from : to === from;
}

// ---------------------------------------------------------------- Tower
const TOWER = {
  ROWS: 9,
  DIFFS: {
    easy: { w: 4, b: 1, name: 'Легко' },
    mid: { w: 3, b: 1, name: 'Середньо' },
    hard: { w: 2, b: 1, name: 'Важко' },
    expert: { w: 3, b: 2, name: 'Експерт' },
  },
};
const towerP = (diff) => (TOWER.DIFFS[diff].w - TOWER.DIFFS[diff].b) / TOWER.DIFFS[diff].w;
const towerMult = (diff, k) => (k <= 0 ? 1 : RTP / Math.pow(towerP(diff), k));

// bombs[row] = array of bomb columns in that row
function towerLayout(seed, diff) {
  const { w, b } = TOWER.DIFFS[diff];
  const randInt = seededRandInt(seed + ':tower');
  const rows = [];
  for (let r = 0; r < TOWER.ROWS; r++) {
    const cols = Array.from({ length: w }, (_, i) => i);
    for (let i = cols.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [cols[i], cols[j]] = [cols[j], cols[i]];
    }
    rows.push(cols.slice(0, b).sort((x, y) => x - y));
  }
  return rows;
}

// ---------------------------------------------------------------- Рулетка (European)
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const ROULETTE_TYPES = {
  num: { mult: 36, test: (n, v) => n === v, values: 37 },
  red: { mult: 2, test: (n) => RED.has(n) },
  black: { mult: 2, test: (n) => n > 0 && !RED.has(n) },
  odd: { mult: 2, test: (n) => n > 0 && n % 2 === 1 },
  even: { mult: 2, test: (n) => n > 0 && n % 2 === 0 },
  low: { mult: 2, test: (n) => n >= 1 && n <= 18 },
  high: { mult: 2, test: (n) => n >= 19 && n <= 36 },
  dozen: { mult: 3, test: (n, v) => n >= 1 && Math.ceil(n / 12) === v, values: 3, from: 1 },
  col: { mult: 3, test: (n, v) => n >= 1 && ((n - 1) % 3) + 1 === v, values: 3, from: 1 },
};
const rouletteSpin = (seed) => seededRandInt(seed + ':roulette')(37);

// bets: [{ type, value, amount }] → validated copy, or throws
function rouletteBets(bets, min, max) {
  if (!Array.isArray(bets) || !bets.length || bets.length > 80) throw new Error('Поставте фішки на стіл');
  const out = [];
  let total = 0;
  for (const b of bets) {
    const t = ROULETTE_TYPES[b?.type];
    const amount = Number(b?.amount);
    if (!t || !Number.isInteger(amount) || amount < min) throw new Error(`Мінімальна фішка — ${min}`);
    let value = null;
    if (t.values) {
      value = Number(b.value);
      const from = t.from || 0;
      if (!Number.isInteger(value) || value < from || value >= from + t.values) throw new Error('Невірна ставка');
    }
    total += amount;
    out.push({ type: b.type, value, amount });
  }
  if (total < min || total > max) throw new Error(`Ставка: від ${min} до ${max}`);
  return { bets: out, total };
}
function roulettePayout(bets, n) {
  let sum = 0;
  for (const b of bets) {
    const t = ROULETTE_TYPES[b.type];
    if (t.test(n, b.value)) sum += b.amount * t.mult;
  }
  return sum;
}

// ---------------------------------------------------------------- Keno
// 40 numbers, 10 are drawn, the player picks 1..10.
const KENO = { N: 40, DRAW: 10, MAX_PICKS: 10 };

function kenoProbs(k) {
  const total = choose(KENO.N, KENO.DRAW);
  return Array.from({ length: k + 1 }, (_, h) => (choose(k, h) * choose(KENO.N - k, KENO.DRAW - h)) / total);
}

// Paytable for k picks: the hits above the most likely one pay, the rarer the hit the more it pays
// (weight ∝ 1 / probability^0.8, capped at MAX_MULT); the scale is bisected so the return is exactly RTP.
function buildKenoTable(k) {
  const p = kenoProbs(k);
  let mode = 0;
  for (let h = 1; h <= k; h++) if (p[h] > p[mode]) mode = h;
  const hmin = mode + 1 <= k ? mode + 1 : k;
  const shape = p.map((pi, h) => (h >= hmin ? Math.pow(1 / pi, 0.8) : 0));
  const ret = (s) => p.reduce((acc, pi, h) => acc + pi * Math.min(MAX_MULT, shape[h] * s), 0);
  let lo = 0, hi = 1;
  while (ret(hi) < RTP) hi *= 2;
  for (let i = 0; i < 90; i++) { const m = (lo + hi) / 2; if (ret(m) < RTP) lo = m; else hi = m; }
  const m = shape.map((v) => (v ? Math.min(MAX_MULT, round2(v * lo)) : 0));
  // 0.01 rounding moves the return a little: fix the residual on the bins where one step fits best
  for (let pass = 0; pass < 6; pass++) {
    const resid = RTP - p.reduce((acc, pi, h) => acc + pi * m[h], 0);
    if (Math.abs(resid) < 0.00005) break;
    let best = null;
    for (let h = hmin; h <= k; h++) {
      const st = Math.round(resid / (p[h] * 0.01));
      if (!st || Math.abs(st) > 30 || m[h] + st * 0.01 < 0.05 || m[h] + st * 0.01 >= MAX_MULT) continue;
      const err = Math.abs(resid - st * p[h] * 0.01);
      if (!best || err < best.err) best = { h, st, err };
    }
    if (!best) break;
    m[best.h] = round2(m[best.h] + best.st * 0.01);
  }
  // keep the table non-decreasing in hits (a rare hit never pays less than a common one)
  for (let h = hmin + 1; h <= k; h++) if (m[h] < m[h - 1]) m[h] = m[h - 1];
  return m;
}
const KENO_TABLES = Array.from({ length: KENO.MAX_PICKS + 1 }, (_, k) => (k ? buildKenoTable(k) : []));
const kenoExpected = (k) => kenoProbs(k).reduce((acc, p, h) => acc + p * KENO_TABLES[k][h], 0);

function kenoPicks(picks) {
  if (!Array.isArray(picks)) return null;
  const set = [...new Set(picks.map(Number))];
  if (set.length !== picks.length || set.length < 1 || set.length > KENO.MAX_PICKS) return null;
  if (!set.every((n) => Number.isInteger(n) && n >= 1 && n <= KENO.N)) return null;
  return set.sort((a, b) => a - b);
}
function kenoDraw(seed) {
  const randInt = seededRandInt(seed + ':keno');
  const nums = Array.from({ length: KENO.N }, (_, i) => i + 1);
  for (let i = nums.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }
  return nums.slice(0, KENO.DRAW).sort((a, b) => a - b); // the order of the draw is irrelevant to the result
}

// ---------------------------------------------------------------- Колесо
// 50 equal segments. Every risk is a list of [multiplier, count]; the rest of the segments pay nothing.
// The sums are chosen so that Σ multiplier = 48.5 = 0.97 × 50 exactly.
const WHEEL = {
  N: 50,
  RISKS: {
    low: [[1.2, 22], [1.5, 10], [2, 3], [1.1, 1]],
    mid: [[1.5, 10], [2, 8], [3, 4], [5.5, 1]],
    high: [[30, 1], [5, 2], [3, 2], [2.5, 1]],
  },
};

function wheelLayout(risk) {
  const list = WHEEL.RISKS[risk];
  if (!list) return null;
  const items = [];
  for (const [m, c] of list) for (let i = 0; i < c; i++) items.push(m);
  items.sort((a, b) => b - a);
  while (items.length < WHEEL.N) items.push(0);
  const seg = new Array(WHEEL.N);
  // spread the values around the wheel with a stride coprime to 50
  items.forEach((m, i) => { seg[(i * 7) % WHEEL.N] = m; });
  return seg;
}
const WHEEL_LAYOUTS = Object.fromEntries(Object.keys(WHEEL.RISKS).map((r) => [r, wheelLayout(r)]));
const wheelSpin = (seed) => seededRandInt(seed + ':wheel')(WHEEL.N);
const wheelExpected = (risk) => WHEEL_LAYOUTS[risk].reduce((a, b) => a + b, 0) / WHEEL.N;


// ---------------------------------------------------------------- Баккара
// Classic punto banco with 8 decks (A = 1, 2–9 face value, 10/J/Q/K = 0), classic third-card rules.
// The paytable is fitted to the house edge of the other games: with the exact 8-deck probabilities
// (Player 44.62%, Banker 45.86%, Tie 9.52%) these total returns (stake included) give ≈ 97%.
// A tied hand returns the stake of a Player/Banker bet.
const BACCARAT = { MULT: { player: 1.96, banker: 1.91, tie: 10.2 }, DECKS: 8 };
const baccVal = (rank) => (rank >= 10 ? 0 : rank);

// draw() → rank 1..13; returns { player: [ranks], banker: [ranks], pTotal, bTotal, outcome }
function baccaratPlay(draw) {
  const total = (h) => h.reduce((a, r) => a + baccVal(r), 0) % 10;
  const P = [], B = [];
  P.push(draw()); B.push(draw()); P.push(draw()); B.push(draw());
  let pt = total(P), bt = total(B);
  if (pt < 8 && bt < 8) {
    let p3 = null;
    if (pt <= 5) { p3 = draw(); P.push(p3); }
    let bankerDraws;
    if (p3 === null) bankerDraws = bt <= 5;
    else {
      const v = baccVal(p3);
      bankerDraws = bt <= 2 || (bt === 3 && v !== 8) || (bt === 4 && v >= 2 && v <= 7) || (bt === 5 && v >= 4 && v <= 7) || (bt === 6 && (v === 6 || v === 7));
    }
    if (bankerDraws) B.push(draw());
    pt = total(P); bt = total(B);
  }
  return { player: P, banker: B, pTotal: pt, bTotal: bt, outcome: pt > bt ? 'player' : bt > pt ? 'banker' : 'tie' };
}

// cards are the first 6 of a seeded shuffle of the 8-deck shoe (a rank can come up at most 32 times)
function baccaratDeal(seed) {
  const randInt = seededRandInt(seed + ':baccarat');
  const suit = seededRandInt(seed + ':baccsuit');
  const shoe = [];
  for (let d = 0; d < BACCARAT.DECKS * 4; d++) for (let r = 1; r <= 13; r++) shoe.push(r);
  for (let i = 0; i < 6; i++) {
    const j = i + randInt(shoe.length - i);
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  let k = 0;
  const hand = baccaratPlay(() => shoe[k++]);
  // suits are only decoration: every dealt card gets one from its own stream
  const dress = (ranks) => ranks.map((rank) => ({ rank, suit: suit(4) }));
  return { ...hand, player: dress(hand.player), banker: dress(hand.banker), cardsUsed: k };
}
// stake multiplier of a settled bet on `side` (0 = lost, 1 = push)
function baccaratMult(side, outcome) {
  if (outcome === 'tie') return side === 'tie' ? BACCARAT.MULT.tie : 1;
  return side === outcome ? BACCARAT.MULT[side] : 0;
}

// ---------------------------------------------------------------- Слоти
// 5 reels × 3 rows, 10 paylines read left to right, 3+ equal symbols from the first reel pay.
// Every cell is an independent draw with the symbol weights below, so each payline sees five independent
// symbols and the return is the exact sum over the lines. Pays are in units of the TOTAL bet per winning
// line (the bet is spread over 10 lines); the table is the base shape scaled to 97% and rounded to 0.01.
const SLOTS = {
  COLS: 5, ROWS: 3,
  SYMBOLS: ['🍒', '🍋', '🍊', '🍇', '🔔', '⭐', '💎', '7️⃣'],
  WEIGHTS: [24, 20, 16, 13, 10, 8, 5, 4],   // out of 100
  LINES: [[1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
    [0, 0, 1, 2, 2], [2, 2, 1, 0, 0], [1, 0, 0, 0, 1], [1, 2, 2, 2, 1], [0, 1, 1, 1, 0]],
  BASE: [[2, 5, 15], [2.5, 6, 20], [3, 8, 25], [4, 10, 40], [6, 20, 80], [10, 40, 200], [20, 100, 500], [40, 250, 1000]],
};
const slotProb = (sym) => SLOTS.WEIGHTS[sym] / 100;
// probability that a payline starts with exactly n (3, 4, 5) equal symbols of `sym` (from the left)
function slotLineP(sym, n) {
  const p = slotProb(sym);
  return n === 5 ? p ** 5 : p ** n * (1 - p);
}
function slotsReturn(pays) {
  let e = 0;
  for (let s = 0; s < SLOTS.SYMBOLS.length; s++) for (let n = 3; n <= 5; n++) e += slotLineP(s, n) * pays[s][n - 3];
  return e * SLOTS.LINES.length;
}
function buildSlotPays() {
  const base = SLOTS.BASE;
  const f = RTP / slotsReturn(base.map((r) => r.map((v) => v / SLOTS.LINES.length)));
  const pays = base.map((r) => r.map((v) => round2((v * f) / SLOTS.LINES.length)));
  // rounding moved the return a bit: walk it back in 0.01 steps on the entries that fit best
  for (let pass = 0; pass < 40; pass++) {
    const resid = RTP - slotsReturn(pays);
    if (Math.abs(resid) < 0.0003) break;
    let best = null;
    for (let sym = 0; sym < pays.length; sym++) for (let k = 0; k < 3; k++) {
      const w = slotLineP(sym, k + 3) * SLOTS.LINES.length * 0.01;
      const st = resid > 0 ? 1 : -1;
      if (pays[sym][k] + st * 0.01 < 0.1 || w > Math.abs(resid) * 1.5) continue;
      const err = Math.abs(resid - st * w);
      if (!best || err < best.err) best = { sym, k, st, err };
    }
    if (!best) break;
    pays[best.sym][best.k] = round2(pays[best.sym][best.k] + best.st * 0.01);
  }
  return pays;
}
const SLOT_PAYS = buildSlotPays();
const slotsExpected = () => slotsReturn(SLOT_PAYS);

function slotsSpin(seed) {
  const randInt = seededRandInt(seed + ':slots');
  const cum = [];
  SLOTS.WEIGHTS.reduce((a, w, i) => { cum[i] = a + w; return a + w; }, 0);
  const grid = Array.from({ length: SLOTS.ROWS }, () => new Array(SLOTS.COLS));
  for (let c = 0; c < SLOTS.COLS; c++) for (let r = 0; r < SLOTS.ROWS; r++) {
    const x = randInt(100);
    grid[r][c] = cum.findIndex((v) => x < v);
  }
  return grid;
}
// → { mult (× total bet), wins: [{ line, sym, n, pay }] }
function slotsEval(grid) {
  const wins = [];
  SLOTS.LINES.forEach((line, li) => {
    const sym = grid[line[0]][0];
    let n = 1;
    while (n < SLOTS.COLS && grid[line[n]][n] === sym) n++;
    if (n >= 3) wins.push({ line: li, sym, n, pay: SLOT_PAYS[sym][n - 3] });
  });
  return { wins, mult: round2(wins.reduce((a, w) => a + w.pay, 0) * 1e6) / 1e6 };
}

module.exports = {
  RTP, MAX_MULT, choose,
  DICE, diceN, diceMult, diceRoll, diceWins,
  MINES, minesLayout, minesSurvival, minesMult,
  HILO, RANKS, SUITS, hiloCards, hiloChance, hiloWins,
  TOWER, towerP, towerMult, towerLayout,
  RED, ROULETTE_TYPES, rouletteSpin, rouletteBets, roulettePayout,
  KENO, KENO_TABLES, kenoProbs, kenoExpected, kenoPicks, kenoDraw,
  WHEEL, WHEEL_LAYOUTS, wheelSpin, wheelExpected,
  BACCARAT, baccVal, baccaratPlay, baccaratDeal, baccaratMult,
  SLOTS, SLOT_PAYS, slotsExpected, slotsSpin, slotsEval,
};
