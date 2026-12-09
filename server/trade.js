// «Вгору/Вниз»: a leveraged position on a simulated (seeded) price.
//
// The price moves on a lattice: every tick it goes up or down by exactly STEP of the entry
// price (a symmetric ±1 random walk), so the position value is an exact martingale and a
// liquidation lands exactly on a lattice point (no overshoot). With L in LEVERAGES the
// liquidation sits N = 1 / (L * STEP) ticks away — an integer for every allowed L.
//
// The player's bet B buys a position worth C = RTP * B (the 3% fee is taken up front):
//   value(k) = C * (1 + dir * k / N),   k = ticks moved from the entry,
//   liquidated when value <= 0 (k = -dir * N), payout = value when the player (or the
//   take-profit / time limit) closes. E[payout] = C = RTP * B for any closing rule.
'use strict';
const { seededRandInt } = require('./engine');

const RTP = 0.97;
const STEP = 0.001;                    // 0.1% of the entry price per tick
const LEVERAGES = [2, 5, 10, 25, 50, 100];
const TICK_MS = 100;
const MAX_TICKS = 1800;                // 3 minutes, then the position is closed at the current value
const HIST_TICKS = 160;                // how much of the past the chart shows at entry
const MIN_TP = 1.05, MAX_TP = 500;

function liqTicks(lev) {
  return Math.round(1 / (lev * STEP));
}

// seed → entry price (900.00 … 1099.99)
function entryPrice(seed, randInt = seededRandInt(seed + ':price')) {
  return 900 + randInt(20000) / 100;
}

// ticks[i] = ±1 for the future, past[i] = ±1 for the history before entry (oldest first)
function walks(seed, ticks = MAX_TICKS, hist = HIST_TICKS) {
  const rf = seededRandInt(seed + ':future');
  const rp = seededRandInt(seed + ':past');
  return {
    future: Array.from({ length: ticks }, () => (rf(2) ? 1 : -1)),
    past: Array.from({ length: hist }, () => (rp(2) ? 1 : -1)),
  };
}

const priceAt = (p0, k) => Math.round(p0 * (1 + STEP * k) * 100) / 100;

// history prices ending at the entry price (oldest first); the walk is replayed backwards from p0
function history(p0, past) {
  const out = [p0];
  let k = 0;
  for (let i = past.length - 1; i >= 0; i--) { k -= past[i]; out.unshift(priceAt(p0, k)); }
  return out;
}

// position value in chips for bet `bet`, direction dir (+1 up / -1 down) after k ticks
function value(bet, dir, lev, k) {
  const c = RTP * bet;
  return Math.max(0, c * (1 + (dir * k) / liqTicks(lev)));
}

function liqPrice(p0, dir, lev) {
  return Math.round(p0 * (1 - dir / lev) * 100) / 100;
}

module.exports = {
  RTP, STEP, LEVERAGES, TICK_MS, MAX_TICKS, HIST_TICKS, MIN_TP, MAX_TP,
  liqTicks, entryPrice, walks, priceAt, history, value, liqPrice,
};
