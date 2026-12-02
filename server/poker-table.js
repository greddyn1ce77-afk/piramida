// Texas Hold'em cash table: seating, timers and the result flow come from Table; one hand is one PokerHand.
'use strict';
const { Table, MIN_ANTES, BUY_IN_ANTES } = require('./table');
const { PokerHand, botMove } = require('./poker');

class PokerTable extends Table {
  constructor(opts) {
    super({ resultMs: 7000, turnMs: 30000, maxSeats: 6, ...opts, game: 'poker' });
    this.runoutMs = opts.runoutMs ?? 1300;
    this.buttonId = null;
  }

  look() {}
  canJoinSvara() { return false; }
  joinSvara() { throw new Error('У цій грі немає свари'); }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (!seat) return;
    seat.leaving = true;
    if (this.phase === 'playing' && this.hand && !this.hand.finished) {
      if (this.hand.turnId === userId) this._afterAction(); // he folds (or checks) at once
    } else {
      this._removeLeavers();
    }
    this._changed();
  }

  // the seat after the previous button (by table order) that is dealt into this hand
  _nextButton(players) {
    const n = this.seats.length;
    const from = Math.max(-1, this.seats.findIndex((s) => s.id === this.buttonId));
    for (let i = 1; i <= n; i++) {
      const s = this.seats[(from + i) % n];
      const idx = players.findIndex((p) => p.id === s.id);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  _startHand() {
    for (const s of this.seats) {
      if (s.isBot && s.stack < this.ante * MIN_ANTES) s.stack = this.ante * BUY_IN_ANTES; // bots rebuy
    }
    const players = this._eligible().slice(0, this.maxSeats);
    if (players.length < 2) return this._toWaiting();
    const button = this._nextButton(players);
    this.buttonId = players[button].id;
    this.handStart = new Map(players.filter((s) => !s.isBot).map((s) => [s.id, s.stack]));
    this.hand = new PokerHand({
      seats: players.map((s) => ({ id: s.id, name: s.name, stack: s.stack })),
      ante: this.ante, button,
    });
    this.phase = 'playing';
    this.lastResult = null;
    this._afterAction();
  }

  act(userId, a) {
    if (this.phase !== 'playing' || !this.hand) throw new Error('Зараз не ваш хід');
    this.hand.act(userId, { type: a.type, amount: a.amount === undefined ? undefined : Number(a.amount) });
    this._afterAction();
  }

  _afterAction() {
    this._clearTimer();
    const h = this.hand;
    for (const p of h.players) {
      const seat = this.seatOf(p.id);
      if (seat) seat.stack = p.stack;
    }
    if (h.finished) {
      this.lastResult = h.result;
      this.resultMs = h.result.showdown ? 8000 : 4500;
      this._recordHistory(h);
      return this._finishResult();
    }
    if (h.phase === 'runout') {
      this._setTimer(() => {
        h.runoutStep();
        this._afterAction();
      }, this.runoutMs);
      this._changed();
      return undefined;
    }
    const cur = this.seatOf(h.turnId);
    if (!cur || cur.leaving) {
      this._setTimer(() => {
        h.forceAct(h.turnId);
        this._afterAction();
      }, cur && !cur.isBot ? 400 : 100);
    } else if (cur.isBot) {
      const [a, b] = this.botDelayMs;
      this._setTimer(() => {
        try { h.act(cur.id, botMove(h, cur.id, this.rand)); } catch { h.forceAct(cur.id); }
        this._afterAction();
      }, a + Math.random() * (b - a));
    } else {
      this._setTimer(() => {
        h.forceAct(cur.id);
        this._afterAction();
      }, this.turnMs);
    }
    this._changed();
    return undefined;
  }

  _recordHistory(hand) {
    if (!this.handStart || typeof this.wallet.recordHand !== 'function') return;
    const r = hand.result;
    for (const [id, before] of this.handStart) {
      const row = r.rows.find((x) => x.id === id);
      if (!row) continue;
      const seat = this.seatOf(id);
      const after = seat ? seat.stack : this.leftStacks.get(id) ?? before;
      const delta = after - before;
      const combo = row.folded ? 'Фолд' : r.showdown ? row.label : 'Без шоудауну';
      this.wallet.recordHand(id, { ts: Date.now(), game: this.game, table: this.name, private: this.isPrivate,
        ante: this.ante, delta, won: delta > 0, folded: !!row.folded, combo });
    }
    this.handStart = null;
    this.leftStacks.clear();
  }

  view(userId) {
    const v = super.view(userId);
    v.buttonId = this.hand ? v.hand.buttonId : this.buttonId;
    return v;
  }
}

module.exports = { PokerTable };
