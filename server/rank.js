// Player ranks. XP = 1 per finished hand + 1 per 100 chips wagered. The reward is cosmetic only (avatar frame + badge): no chips.
'use strict';

const RANKS = [
  [0, 'Новачок'], [50, 'Гравець'], [150, 'Азартний'], [400, 'Знавець'], [900, 'Майстер'],
  [1800, 'Профі'], [3500, 'Експерт'], [7000, 'Магнат'], [14000, 'Легенда'], [30000, 'Фараон'],
];

const xpOf = (u) => (u?.stats?.hands || 0) + Math.floor((u?.turn || 0) / 100);

function rankOf(xp) {
  xp = Math.max(0, Math.floor(xp) || 0);
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1][0]) i++;
  const from = RANKS[i][0];
  const next = RANKS[i + 1] ? RANKS[i + 1][0] : null;
  return { lv: i + 1, name: RANKS[i][1], xp, from, next, nextName: RANKS[i + 1] ? RANKS[i + 1][1] : null, pct: next == null ? 100 : Math.floor(((xp - from) / (next - from)) * 100) };
}

module.exports = { RANKS, xpOf, rankOf };
