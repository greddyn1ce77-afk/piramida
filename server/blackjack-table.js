// Blackjack table: seating, timers and the result flow come from Table; the round is one BlackjackHand
// (betting → players act → the house dealer plays card by card → settlement).
'use strict';
const { Table, MIN_ANTES, BUY_IN_ANTES } = require('./table');
const { BlackjackHand, botBet, botMove } = require('./blackjack');

class BlackjackTable extends Table {
  constructor(opts) {
    super({ resultMs: 7000, maxSeats: 5, ...opts, game: 'blackjack' });
    this.betMs = opts.betMs ?? 15000;
    this.dealerMs = opts.dealerMs ?? 800;
    this.betDeadline = null;
  }

  look() {}
  canJoinSvara() { return false; }
  joinSvara() { throw new Error('У цій грі немає свари'); }

  join(user) {
    const seat = super.join(user);
    const h = this.hand;
    if (!seat.isBot && this.phase === 'playing' && h && h.phase === 'betting' && h.addLatePlayer(seat)) {
      this.handStart?.set(seat.id, seat.stack);
      this._changed();
    }
    return seat;
  }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (!seat) return;
    seat.leaving = true;
    if (this.phase === 'playing' && this.hand && !this.hand.finished) {
      if (this.hand.phase === 'betting') this.hand.skip(userId);
      this._afterAction(); // a bet already placed stays in the game, the hand plays on
    } else {
      this._removeLeavers();
    }
    this._changed();
  }

  _startHand() {
    for (const s of this.seats) {
      if (s.isBot && s.stack < this.ante * MIN_ANTES) s.stack = this.ante * BUY_IN_ANTES; // bots rebuy
    }
    const players = this._eligible().slice(0, 5);
    if (players.length < 1) return this._toWaiting();
    this.handStart = new Map(players.filter((s) => !s.isBot).map((s) => [s.id, s.stack]));
    this.hand = new BlackjackHand({
      seats: players.map((s) => ({ id: s.id, name: s.name, stack: s.stack })),
      ante: this.ante,
    });
    this.betDeadline = Date.now() + this.betMs;
    this.phase = 'playing';
    this.lastResult = null;
    this._afterAction();
  }

  act(userId, a) {
    if (this.phase !== 'playing' || !this.hand) throw new Error('Зараз не ваш хід');
    const h = this.hand;
    if (a.type === 'bet') h.bet(userId, Number(a.amount));
    else if (a.type === 'skip') h.skip(userId);
    else h.act(userId, a);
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
      if (h.result.type !== 'settled') { // nobody bet: no result screen, straight to the next round
        this.handStart = null;
        this.leftStacks.clear();
        this._removeLeavers();
        return this._toWaiting();
      }
      this.lastResult = h.result;
      this._recordHistory(h);
      return this._finishResult();
    }
    if (h.phase === 'betting') return this._betTick();
    if (h.phase === 'dealer') {
      this._setTimer(() => {
        h.dealerStep();
        this._afterAction();
      }, this.dealerMs);
      this._changed();
      return undefined;
    }
    const cur = this.seatOf(h.turnId);
    if (!cur || cur.leaving) {
      h.forceAct(h.turnId);
      return this._afterAction();
    }
    if (cur.isBot) {
      const [a, b] = this.botDelayMs;
      this._setTimer(() => {
        try { h.act(cur.id, { type: botMove(h, cur.id, this.rand) }); } catch { h.forceAct(cur.id); }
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

  // betting round: bots bet one after another, humans have until betDeadline
  _betTick() {
    const h = this.hand;
    for (const p of h.players.filter((x) => x.status === 'betting')) {
      const seat = this.seatOf(p.id);
      if (!seat || seat.leaving) h.skip(p.id);
    }
    if (h.phase !== 'betting') return this._afterAction();
    const remaining = this.betDeadline - Date.now();
    if (remaining <= 0) {
      h.closeBetting();
      return this._afterAction();
    }
    const bots = h.players.filter((p) => p.status === 'betting' && this.seatOf(p.id)?.isBot);
    if (bots.length) {
      const delay = Math.min(remaining, 600 + this.rand() * 1500);
      this._setTimer(() => {
        if (Date.now() >= this.betDeadline - 5) h.closeBetting();
        else {
          const p = bots[Math.floor(this.rand() * bots.length)];
          try { h.bet(p.id, botBet(h, p, this.rand)); } catch { h.skip(p.id); }
        }
        this._afterAction();
      }, delay);
    } else {
      this._setTimer(() => {
        h.closeBetting();
        this._afterAction();
      }, remaining);
    }
    this.deadline = this.betDeadline;
    this._changed();
    return undefined;
  }

  _recordHistory(hand) {
    if (!this.handStart || typeof this.wallet.recordHand !== 'function') return;
    const r = hand.result;
    for (const [id, before] of this.handStart) {
      const row = r.rows.find((x) => x.id === id);
      if (!row) continue; // sat out
      const seat = this.seatOf(id);
      const after = seat ? seat.stack : this.leftStacks.get(id) ?? before;
      const delta = after - before;
      const combo = row.outcome === 'push' ? 'Нічия' : row.label;
      this.wallet.recordHand(id, { ts: Date.now(), game: this.game, table: this.name, private: this.isPrivate,
        ante: this.ante, delta, won: delta > 0, folded: false, combo });
    }
    this.handStart = null;
    this.leftStacks.clear();
  }

  view(userId) {
    const v = super.view(userId);
    v.betMs = this.betMs;
    return v;
  }
}

module.exports = { BlackjackTable };
