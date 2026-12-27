// «Спільна ракета»: one rocket for everybody. A round has a betting window, then the flight, then a short pause.
// Everybody sees the same flight and takes their own win with «Забрати». The crash point comes from the round seed
// (same math as the personal «Ракета», see crash.js): P(crash >= m) = 0.97 / m, so every cash-out strategy returns exactly 97%.
// The round seed's hash is public from the start of the betting window, the seed itself after the crash.
'use strict';
const { newSeed, seedHash } = require('./engine');
const crash = require('./crash');

const BET_MIN = 10;
const BET_MAX = 5000;
const BET_MS = 8000;       // betting window
const PAUSE_MS = 3500;     // after the crash
const HIST_KEEP = 30;
const LIST_KEEP = 40;      // players shown in the live list
const PUSH_MS = 200;       // list updates are batched

const round2 = (x) => Math.round(x * 100) / 100;

class RocketRoom {
  constructor({ wallet, emit, settle, now = () => Date.now(), betMs = BET_MS, pauseMs = PAUSE_MS, betMin = BET_MIN, betMax = BET_MAX }) {
    this.betMin = betMin;
    this.betMax = betMax;
    this.wallet = wallet;
    this.emit = emit;       // (userId, message) => false when offline
    this.settle = settle;   // (amount, seed) => whole chips, stochastic rounding
    this.now = now;
    this.betMs = betMs;
    this.pauseMs = pauseMs;
    this.subs = new Map();  // userId → display name
    this.hist = [];         // last crash points, newest first
    this.round = null;
    this.timers = [];
    this.pushTimer = null;
    this.seq = 0;
  }

  // ---------- subscription ----------
  join(id, name) {
    this.subs.set(id, String(name || 'Гравець').slice(0, 24));
    if (!this.round) this._newRound();
    this.emit(id, { t: 'solo', ev: 'rocketState', ...this._state(id) });
  }

  leave(id) {
    this.subs.delete(id);
  }

  // ---------- round lifecycle ----------
  _after(ms, fn) {
    const t = setTimeout(() => { this.timers = this.timers.filter((x) => x !== t); fn(); }, ms);
    t.unref?.();
    this.timers.push(t);
    return t;
  }

  _clear() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    clearTimeout(this.pushTimer);
    this.pushTimer = null;
  }

  _newRound() {
    this._clear();
    const seed = newSeed();
    this.round = {
      id: ++this.seq, seed, hash: seedHash(seed), c: crash.crashPoint(seed), phase: 'bet',
      betEnd: this.now() + this.betMs, startTs: 0, bets: new Map(),
    };
    this._broadcast((id) => ({ t: 'solo', ev: 'rocketRound', round: this._roundView(), bets: [], mine: null, balance: this.wallet.balance(id) }));
    this._after(this.betMs, () => this._fly());
  }

  _fly() {
    const r = this.round;
    r.phase = 'fly';
    r.startTs = this.now();
    this._broadcast((id) => ({ t: 'solo', ev: 'rocketFly', round: this._roundView(), bets: this._list(id) }));
    for (const b of r.bets.values()) {
      if (b.auto && b.auto <= r.c) this._after(crash.timeFor(b.auto), () => this._cash(b, b.auto));
    }
    this._after(crash.timeFor(round2(r.c + 0.01)), () => this._crash());
  }

  _crash() {
    const r = this.round;
    if (!r || r.phase !== 'fly') return;
    r.phase = 'crash';
    for (const b of r.bets.values()) {
      if (b.cashed != null) continue;
      b.payout = 0;
      this._record(b, `💥 ${r.c.toFixed(2)}`);
    }
    this.hist.unshift({ c: r.c });
    if (this.hist.length > HIST_KEEP) this.hist.length = HIST_KEEP;
    this._broadcast((id) => ({ t: 'solo', ev: 'rocketCrash', round: this._roundView(), bets: this._list(id), hist: this.hist,
      mine: this._mine(id), balance: this.wallet.balance(id) }));
    this._after(this.pauseMs, () => {
      if (this.subs.size === 0) { this.round = null; return; } // nobody is watching: sleep until somebody joins
      this._newRound();
    });
  }

  // ---------- actions ----------
  bet(id, name, { bet, auto }) {
    const r = this.round;
    if (!this.subs.has(id)) throw new Error('Відкрийте гру, щоб робити ставки');
    if (!r || r.phase !== 'bet' || this.now() >= r.betEnd) throw new Error('Ставки на цей політ уже закриті');
    if (r.bets.has(id)) throw new Error('Ви вже зробили ставку на цей політ');
    bet = Number(bet);
    if (!Number.isInteger(bet) || bet < this.betMin || bet > this.betMax) throw new Error(`Ставка: від ${this.betMin} до ${this.betMax}`);
    if (auto != null && auto !== '') {
      auto = round2(Number(auto));
      if (!(auto >= crash.MIN_CASHOUT && auto <= crash.MAX_CRASH)) throw new Error(`Авто-вивід: від ${crash.MIN_CASHOUT} до ${crash.MAX_CRASH}`);
    } else auto = null;
    if (this.wallet.balance(id) < bet) throw new Error('Недостатньо фішок');
    this.wallet.guard?.(id);   // daily limits / pause
    this.wallet.take(id, bet, 'rocket_bet');
    r.bets.set(id, { id, name: this.subs.get(id) || String(name || 'Гравець').slice(0, 24), bet, auto, cashed: null, payout: null });
    this.emit(id, { t: 'solo', ev: 'rocketMine', mine: this._mine(id), balance: this.wallet.balance(id) });
    this._schedulePush();
  }

  cashout(id) {
    const r = this.round;
    const b = r?.bets.get(id);
    if (!r || r.phase !== 'fly' || !b || b.cashed != null) throw new Error('Немає чого забирати');
    const x = crash.multiplierAt(this.now() - r.startTs);
    if (x < crash.MIN_CASHOUT) throw new Error('Ще рано забирати');
    if (x > r.c) throw new Error('Занадто пізно: ракета вже вибухнула');
    this._cash(b, x);
  }

  _cash(b, x) {
    const r = this.round;
    if (!r || r.phase !== 'fly' || b.cashed != null) return;
    b.cashed = x;
    b.payout = this.settle(b.bet * x, `${r.seed}:${b.id}`);
    if (b.payout > 0) this.wallet.give(b.id, b.payout, 'rocket_win');
    this._record(b, `×${x.toFixed(2)}`);
    this.emit(b.id, { t: 'solo', ev: 'rocketMine', mine: this._mine(b.id), cashedNow: true, balance: this.wallet.balance(b.id) });
    this._schedulePush();
  }

  _record(b, combo) {
    if (typeof this.wallet.recordHand !== 'function') return;
    this.wallet.recordHand(b.id, { ts: this.now(), game: 'rocket', table: 'Ракета', private: false,
      ante: b.bet, delta: (b.payout || 0) - b.bet, won: (b.payout || 0) > b.bet, folded: false, combo });
  }

  // ---------- views ----------
  _roundView() {
    const r = this.round;
    const v = { id: r.id, phase: r.phase, hash: r.hash, serverNow: this.now() };
    if (r.phase === 'bet') v.left = Math.max(0, r.betEnd - v.serverNow);
    if (r.phase === 'fly') v.elapsed = v.serverNow - r.startTs;
    if (r.phase === 'crash') { v.c = r.c; v.seed = r.seed; v.elapsed = crash.timeFor(round2(r.c + 0.01)); }
    return v;
  }

  _mine(id) {
    const b = this.round?.bets.get(id);
    return b ? { bet: b.bet, auto: b.auto, cashed: b.cashed, payout: b.payout } : null;
  }

  // the live list: biggest bets first, "me" marks the viewer
  _list(viewer) {
    const r = this.round;
    if (!r) return [];
    const reveal = r.phase !== 'bet';
    return [...r.bets.values()].sort((a, b) => b.bet - a.bet).slice(0, LIST_KEEP).map((b) => ({
      n: b.name, b: b.bet, x: b.cashed, p: b.payout, a: reveal && b.auto && b.id === viewer ? b.auto : null, me: b.id === viewer,
    }));
  }

  _state(id) {
    return { balance: this.wallet.balance(id), bounds: { min: this.betMin, max: this.betMax }, hist: this.hist,
      round: this._roundView(), bets: this._list(id), mine: this._mine(id), players: this.subs.size };
  }

  _broadcast(build) {
    for (const id of [...this.subs.keys()]) this.emit(id, build(id));
  }

  _schedulePush() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      if (!this.round) return;
      this._broadcast((id) => ({ t: 'solo', ev: 'rocketBets', bets: this._list(id), players: this.subs.size }));
    }, PUSH_MS);
    this.pushTimer.unref?.();
  }

  destroy() {
    this._clear();
    this.subs.clear();
    this.round = null;
  }
}

module.exports = { RocketRoom, BET_MIN, BET_MAX, BET_MS, PAUSE_MS };
