// Bot opponent for classic Seka: plays circle after circle, raises with strong hands,
// asks to «вскритися» more and more often as the circles go by, folds weak hands when it gets expensive.
'use strict';

const BOT_NAMES = ['Бот Петро', 'Бот Оксана', 'Бот Тарас', 'Бот Галя', 'Бот Микола', 'Бот Ірина'];

const clamp = (x) => Math.min(1, Math.max(0, x));

function botDecision(view, me, rand = Math.random) {
  const L = view.legal;
  const strength = clamp((me.score.points - 11) / 23);    // 11 pts → 0, 34 pts → 1
  const circle = view.circle;
  const price = L.callCost / Math.max(1, view.pot + L.callCost);
  const reveal = { type: 'reveal' };
  const call = { type: 'call' };
  const fold = { type: 'fold' };

  if (L.short) {
    if (L.canReveal && strength > 0.4) return reveal;
    return strength > 0.55 ? call : fold;
  }

  // the longer the hand goes, the more likely we want to see cards
  const revealUrge = circle < 2 ? 0 : Math.min(0.9, 0.12 + 0.13 * (circle - 2)) * (strength > 0.3 ? 1 : 0.6);
  if (L.canReveal && (circle >= 7 || rand() < revealUrge)) return reveal;

  if (L.canRaise && (strength > 0.7 || rand() < 0.05) && rand() < 0.45) {
    const steps = Math.max(0, Math.round(((L.raiseMax - L.raiseMin) / view.ante) * strength * rand() * 0.5));
    return { type: 'raise', to: Math.min(L.raiseMax, L.raiseMin + steps * view.ante) };
  }
  if (strength > 0.38) return call;
  if (strength > 0.22 && price < 0.25 && rand() < 0.7) return call;
  if (L.canReveal && rand() < 0.2) return reveal;   // cheap check instead of folding
  return price < 0.12 && rand() < 0.5 ? call : fold;
}

// A bot playing «в темну» looks at its cards once the betting gets expensive or the hand drags on.
function botWantsToLook(view, rand = Math.random) {
  if (view.legal.callCost > view.ante * 2 || view.circle >= 3) return true;
  return rand() < 0.25;
}

// Decision without seeing the cards: keep going cheaply, sometimes push.
function botBlindDecision(view, rand = Math.random) {
  const L = view.legal;
  const r = rand();
  if (L.canReveal && view.circle >= 3 && r < 0.15) return { type: 'reveal' };
  if (L.canRaise && r < 0.25) return { type: 'raise', to: L.raiseMin };
  if (r < 0.95) return { type: 'call' };
  return { type: 'fold' };
}

module.exports = { botDecision, botBlindDecision, botWantsToLook, BOT_NAMES };
