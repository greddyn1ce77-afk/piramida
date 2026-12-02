// «Ракета» (crash). The multiplier grows exponentially with time; the round ends at a hidden
// crash point derived from the round seed. P(crash point >= m) = RTP / m for every m in
// [1.01, MAX], so any cash-out strategy returns exactly RTP on average.
'use strict';
const crypto = require('crypto');

const RTP = 0.97;
const RATE = 0.00012;        // growth per ms: x(t) = exp(RATE * t)
const MIN_CASHOUT = 1.01;
const MAX_CRASH = 1000;

// seed → crash point (2 decimals, >= 1.00, <= MAX_CRASH)
function crashPoint(seed) {
  const h = crypto.createHmac('sha256', seed).update('crash').digest();
  const u = (h.readUInt32BE(0) * 2 ** 21 + (h.readUInt32BE(4) >>> 11)) / 2 ** 53; // 53 random bits → [0,1)
  const y = RTP / (1 - u);                       // P(y >= m) = RTP / m
  return Math.max(1, Math.min(MAX_CRASH, Math.floor(y * 100 + 1e-9) / 100));
}

// multiplier shown after `ms` of flight (floored to 0.01)
function multiplierAt(ms) {
  return Math.floor(Math.exp(RATE * Math.max(0, ms)) * 100 + 1e-9) / 100;
}

// first moment (ms) when the displayed multiplier is >= m
function timeFor(m) {
  return Math.ceil(Math.log(m) / RATE);
}

module.exports = { RTP, RATE, MIN_CASHOUT, MAX_CRASH, crashPoint, multiplierAt, timeFor };
