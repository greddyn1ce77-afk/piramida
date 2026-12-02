// «21» table: reuses seating, timers, bots' wallet handling and result flow from Table,
// replaces the hand lifecycle (banker rotation → betting → play → settlement).
'use strict';
const { Table, MIN_ANTES, BUY_IN_ANTES } = require('./table');
const { OchkoHand, botBet, botMove } = require('./ochko');

class OchkoTable extends Table {
  constructor(opts) {
    super({ resultMs: 7000, ...opts, game: 'ochko' });
    this.bankerId = null;
    this.betMs = opts.betMs ?? 15000;
    this.betDeadline = null;
  }

  // «21» has neither blind play nor svara
  look() {}
  canJoinSvara() { return false; }
  joinSvara() { throw new Error('У цій грі немає свари'); }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (!seat) return;
    seat.leaving = true;
    if (this.phase === 'playing' && this.hand && !this.hand.finished) {
      // the hand plays on without them: a bet already placed stays in the game
      if (this.hand.phase === 'betting') this.hand.skip(userId);
      this._afterAction();
    } else {
      this._removeLeavers();
    }
    this._changed();
  }

  _startHand() {
    for (const s of this.seats) {
      if (s.isBot && s.stack < this.ante * MIN_ANTES) s.stack = this.ante * BUY_IN_ANTES; // bots rebuy
    }
    const players = this._eligible();
    if (players.length < 2) return this._toWaiting();
    const n = players.length;
    // the bank passes clockwise; skip anyone who can't cover the bets
    const prev = players.findIndex((p) => p.id === this.bankerId);
    const first = prev < 0 ? 0 : (prev + 1) % n;
    let banker = players[first];
    for (let k = 0; k < n; k++) {
      const cand = players[(first + k) % n];
      if (cand.stack >= this.ante * 2 * (n - 1)) { banker = cand; break; }
    }
    this.bankerId = banker.id;
    this.handStart = new Map(players.filter((s) => !s.isBot).map((s) => [s.id, s.stack]));
    this.hand = new OchkoHand({
      seats: players.map((s) => ({ id: s.id, name: s.name, stack: s.stack })),
      bankerId: banker.id, ante: this.ante,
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
      if (h.result.type !== 'settled') { // nobody bet: no result screen, straight to the next hand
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

    const cur = this.seatOf(h.turnId);
    if (!cur || cur.leaving) {
      h.forceAct(h.turnId);
      return this._afterAction();
    }
    if (cur.isBot) {
      const [a, b] = this.botDelayMs;
      this._setTimer(() => {
        const move = botMove(h, cur.id, this.rand);
        try { h.act(cur.id, { type: move }); } catch { h.forceAct(cur.id); }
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
      const delay = Math.min(remaining, 700 + this.rand() * 1800);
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
  }

  // one history line per finished hand for every human who bet or held the bank
  _recordHistory(hand) {
    if (!this.handStart || typeof this.wallet.recordHand !== 'function') return;
    const r = hand.result;
    for (const [id, before] of this.handStart) {
      const row = r.rows.find((x) => x.id === id);
      const isBanker = id === r.bankerId;
      if (!row && !isBanker) continue; // sat out
      const seat = this.seatOf(id);
      const after = seat ? seat.stack : this.leftStacks.get(id) ?? before;
      const delta = after - before;
      const combo = isBanker ? `Банкір: ${r.banker.label}` : row.label;
      this.wallet.recordHand(id, { ts: Date.now(), game: this.game, table: this.name, private: this.isPrivate,
        ante: this.ante, delta, won: delta > 0, folded: false, combo });
    }
    this.handStart = null;
    this.leftStacks.clear();
  }

  view(userId) {
    const v = super.view(userId);
    v.bankerId = this.bankerId;
    v.betMs = this.betMs;
    return v;
  }
}

module.exports = { OchkoTable };
