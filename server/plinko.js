// Plinko: a ball falls through `rows` rows of pegs, going left or right with p = 1/2 at each peg.
// The bin index = number of "right" moves, so bin probabilities are binomial.
// Multiplier tables are built so that the expected return is exactly RTP (97%) for every
// (risk, rows) pair — see test/solo.test.js.
'use strict';
const { seededRandInt } = require('./engine');

const RTP = 0.97;
const ROWS = [8, 9, 10, 11, 12, 13, 14, 15, 16];
const RISKS = ['low', 'mid', 'high'];
const MAX_MULT = 1000;

// how steep the payout curve is: edge/center ratio grows with risk and with rows
const RISK_GAIN = { low: 3.0, mid: 6.2, high: 9.4 };
const RISK_POW = { low: 2.2, mid: 3.2, high: 4.2 };

function binomial(rows) {
  const p = [1];
  for (let i = 0; i < rows; i++) {
    const next = new Array(p.length + 1).fill(0);
    for (let j = 0; j < p.length; j++) { next[j] += p[j] / 2; next[j + 1] += p[j] / 2; }
    p.splice(0, p.length, ...next);
  }
  return p; // length rows+1, sums to 1
}

function round2(x) { return Math.round(x * 100) / 100; }

function buildTable(risk, rows) {
  const p = binomial(rows);
  const mid = rows / 2;
  const shape = p.map((_, i) => Math.exp(RISK_GAIN[risk] * (rows / 16) * Math.pow(Math.abs(i - mid) / mid, RISK_POW[risk])));
  const ret = (scale) => p.reduce((s, pi, i) => s + pi * Math.min(MAX_MULT, shape[i] * scale), 0);
  // bisection on the scale so that the capped curve still returns exactly RTP
  let lo = 0, hi = 1;
  while (ret(hi) < RTP) hi *= 2;
  for (let k = 0; k < 80; k++) { const m = (lo + hi) / 2; if (ret(m) < RTP) lo = m; else hi = m; }
  const m = shape.map((v) => Math.min(MAX_MULT, round2(v * lo)));
  // rounding to 0.01 shifts the return a little: fix the residual with whole 0.01 steps on the
  // bin where that step is closest to it (keeps the table symmetric, only touches inner bins)
  for (let pass = 0; pass < 4; pass++) {
    const resid = RTP - p.reduce((s, pi, i) => s + pi * m[i], 0);
    if (Math.abs(resid) < 0.00005) break;
    let best = null;
    const half = Math.floor(rows / 2);
    for (let i = 0; i <= half; i++) {
      const w = p[i] * (i === rows - i ? 1 : 2); // mirrored pair moves together
      const k = Math.round(resid / (w * 0.01));
      if (k === 0 || Math.abs(k) > 12 || m[i] + k * 0.01 < 0.1 || m[i] + k * 0.01 >= MAX_MULT) continue;
      const err = Math.abs(resid - k * w * 0.01);
      if (!best || err < best.err) best = { i, k, err };
    }
    if (!best) break;
    const v = round2(m[best.i] + best.k * 0.01);
    m[best.i] = v;
    m[rows - best.i] = v;
  }
  return m;
}

const TABLES = {};
for (const risk of RISKS) {
  TABLES[risk] = {};
  for (const rows of ROWS) TABLES[risk][rows] = buildTable(risk, rows);
}

function table(risk, rows) {
  return TABLES[risk]?.[rows] || null;
}

function expectedReturn(risk, rows) {
  const p = binomial(rows);
  return table(risk, rows).reduce((s, m, i) => s + m * p[i], 0);
}

// seed → path of 0/1 moves (1 = right); bin = sum of moves
function drop(seed, rows) {
  const randInt = seededRandInt(seed + ':plinko');
  const path = [];
  for (let i = 0; i < rows; i++) path.push(randInt(2));
  const bin = path.reduce((a, b) => a + b, 0);
  return { path, bin };
}

module.exports = { RTP, ROWS, RISKS, MAX_MULT, TABLES, table, expectedReturn, drop, binomial };
