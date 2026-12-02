// «Дурак» table: seating, timers and the result flow come from Table; the hand lifecycle is one DurakHand.
'use strict';
const { Table, MIN_ANTES, BUY_IN_ANTES } = require('./table');
const { DurakHand, botMove } = require('./durak');

class DurakTable extends Table {
  constructor(opts) {
    super({ resultMs: 8000, turnMs: 30000, ...opts, game: 'durak' });
    this.mode = opts.mode === 'perevodnoy' ? 'perevodnoy' : 'podkidnoy';
  }

  look() {}
  canJoinSvara() { return false; }
  joinSvara() { throw new Error('У цій грі немає свари'); }

  summary() {
    return { ...super.summary(), mode: this.mode };
  }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (!seat) return;
    seat.leaving = true;
    if (this.phase === 'playing' && this.hand && !this.hand.finished) {
      this._afterAction(); // a bot plays on for him, the ante stays in the pot
    } else {
      this._removeLeavers();
    }
    this._changed();
  }

  _startHand() {
    for (const s of this.seats) {
      if (s.isBot && s.stack < this.ante * MIN_ANTES) s.stack = this.ante * BUY_IN_ANTES; // bots rebuy
    }
    const players = this._eligible().slice(0, 6);
    if (players.length < 2) return this._toWaiting();
    this.handStart = new Map(players.filter((s) => !s.isBot).map((s) => [s.id, s.stack]));
    this.hand = new DurakHand({
      seats: players.map((s) => ({ id: s.id, name: s.name, stack: s.stack })),
      ante: this.ante, mode: this.mode,
    });
    this.phase = 'playing';
    this.lastResult = null;
    this._afterAction();
  }

  act(userId, a) {
    if (this.phase !== 'playing' || !this.hand) throw new Error('Зараз не ваш хід');
    this.hand.act(userId, a);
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
      this._recordHistory(h);
      return this._finishResult();
    }
    const cur = this.seatOf(h.actorId);
    if (!cur || cur.isBot || cur.leaving) {
      const [a, b] = cur && cur.leaving && !cur.isBot ? [500, 1200] : this.botDelayMs;
      this._setTimer(() => {
        try { h.act(cur.id, botMove(h, cur.id, this.rand)); } catch { h.forceAct(h.actorId); }
        this._afterAction();
      }, a + Math.random() * (b - a));
    } else {
      this._setTimer(() => {
        h.forceAct(cur.id);
        this._afterAction();
      }, this.turnMs);
    }
    this._changed();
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
      const combo = r.type === 'draw' ? 'Нічия' : id === r.durakId ? 'Дурак' : `Вийшов ${row.place}-м`;
      this.wallet.recordHand(id, { ts: Date.now(), game: this.game, table: this.name, private: this.isPrivate,
        ante: this.ante, delta, won: delta > 0, folded: false, combo });
    }
    this.handStart = null;
    this.leftStacks.clear();
  }

  view(userId) {
    const v = super.view(userId);
    v.mode = this.mode;
    return v;
  }
}

module.exports = { DurakTable };
