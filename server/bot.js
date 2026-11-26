// Simple bot opponent: decides by hand strength with a little randomness.
'use strict';

const BOT_NAMES = ['Бот Петро', 'Бот Оксана', 'Бот Тарас', 'Бот Галя', 'Бот Микола', 'Бот Ірина'];

function botDecision(view, me, rand = Math.random) {
  const legal = view.legal;
  const pts = me.score.points;
  const toCall = legal.toCall;
  const pressure = toCall / Math.max(1, view.pot); // how expensive staying is

  // strength 0..1
  const strength = Math.min(1, Math.max(0, (pts - 11) / 23));
  const bluff = rand() < 0.08;

  if (legal.canRaise && (strength > 0.65 || bluff) && rand() < 0.6) {
    const span = legal.raiseMax - legal.raiseMin;
    const to = legal.raiseMin + Math.round(span * Math.min(1, strength * rand()) / view.ante) * view.ante;
    return { type: 'raise', to: Math.min(legal.raiseMax, Math.max(legal.raiseMin, to)) };
  }
  if (strength > 0.35 || pressure < 0.25 || bluff) return { type: 'call' };
  if (strength > 0.2 && pressure < 0.6 && rand() < 0.5) return { type: 'call' };
  return { type: 'fold' };
}

module.exports = { botDecision, BOT_NAMES };
