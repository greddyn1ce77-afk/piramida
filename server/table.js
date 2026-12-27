// A table: seats, hand lifecycle, timers, bots, «свара» re-deals.
'use strict';
const { Hand, scoreHand } = require('./engine');
const { botDecision, botBlindDecision, botWantsToLook, BOT_NAMES } = require('./bot');

const BUY_IN_ANTES = 50;     // buy-in = 50 antes
const MIN_ANTES = 2;         // need at least 2 antes to be dealt in
const CHAT_MAX = 120;        // chars per chat message
const CHAT_GAP_MS = 2000;    // min gap between one player's messages
const CHAT_KEEP = 50;        // messages kept per table
let chatSeq = 0;

let botCounter = 0;

class Table {
  constructor({ id, game = 'seka', name, ante, wallet, onChange, maxSeats = 6, turnMs = 25000, startDelayMs = 3000,
    resultMs = 5000, svaraJoinMs = 9000, botDelayMs = [2500, 6000], autoBots = true, isPrivate = false, code = null,
    inviteLink = null, rand = Math.random, onChat = null }) {
    Object.assign(this, { id, game, name, ante, wallet, onChange, maxSeats, turnMs, startDelayMs, resultMs, svaraJoinMs,
      botDelayMs, autoBots, isPrivate, code, inviteLink, rand, onChat });
    this.seats = [];
    this.hand = null;
    this.phase = 'waiting'; // waiting | countdown | playing | result
    this.dealer = 0;
    this.svara = null;      // { ids, pot, joinCost, origIds } when the next hand is a re-deal
    this.timer = null;
    this.deadline = null;
    this.lastResult = null;
    this.leftStacks = new Map(); // stacks of players who left mid svara chain
    this.chatLog = [];      // last CHAT_KEEP messages of this table
    this.chatLast = new Map(); // userId → ts of the last message (rate limit)
    this.handStart = null;  // Map id → stack before the hand (kept through svara re-deals) for history
  }

  get humans() {
    return this.seats.filter((s) => !s.isBot);
  }

  // table chat: seated players only, plain text, rate limited
  chat(userId, raw) {
    const seat = this.seatOf(userId);
    if (!seat || seat.isBot) throw new Error('Чат доступний лише за столом');
    const text = String(raw ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = [...text];
    if (chars.length === 0) return null;
    if (chars.length > CHAT_MAX) throw new Error(`Повідомлення задовге (до ${CHAT_MAX} символів)`);
    const now = Date.now();
    if (now - (this.chatLast.get(userId) || 0) < CHAT_GAP_MS) throw new Error('Не так швидко');
    this.chatLast.set(userId, now);
    const entry = { id: ++chatSeq, ts: now, from: userId, name: seat.name, text };
    this.chatLog.push(entry);
    if (this.chatLog.length > CHAT_KEEP) this.chatLog.shift();
    if (this.onChat) this.onChat(this, entry);
    return entry;
  }

  seatOf(id) {
    return this.seats.find((s) => s.id === id);
  }

  summary() {
    return { id: this.id, game: this.game, name: this.name, ante: this.ante, players: this.seats.length,
      humans: this.humans.length, maxSeats: this.maxSeats, private: this.isPrivate };
  }

  // ---------- seating ----------
  join(user) {
    const existing = this.seatOf(user.id);
    if (existing) {
      existing.leaving = false;
      return existing;
    }
    if (this.seats.length >= this.maxSeats) this._bumpBot();
    if (this.seats.length >= this.maxSeats) throw new Error('Стіл заповнений');
    const want = this.ante * BUY_IN_ANTES;
    if (this.wallet.balance(user.id) < this.ante * MIN_ANTES) throw new Error('Недостатньо фішок для цього столу');
    this.wallet.guard?.(user.id);   // daily limits / pause
    const stack = this.wallet.take(user.id, want, 'buy_in');
    const seat = { id: user.id, name: user.name, isBot: false, stack, leaving: false };
    this.seats.push(seat);
    this._changed();
    this._schedule();
    return seat;
  }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (!seat) return;
    seat.leaving = true;
    if (this.phase === 'playing' && this.hand && !this.hand.finished) {
      this.hand.forceFold(userId);
      this._afterAction();
    } else {
      this._removeLeavers();
    }
    this._changed();
  }

  addBot() {
    if (this.seats.length >= this.maxSeats) throw new Error('Стіл заповнений');
    const used = new Set(this.seats.map((s) => s.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || `Бот ${++botCounter}`;
    this.seats.push({ id: `bot${++botCounter}`, name, isBot: true, stack: this.ante * BUY_IN_ANTES, leaving: false });
    this._changed();
    this._schedule();
  }

  // «в темну»: a player decides to look at their cards
  look(userId) {
    if (this.phase !== 'playing' || !this.hand || this.hand.finished) return;
    this.hand.look(userId);
    this._changed();
  }

  // «підсадка до свари»: a player outside the tie buys into the re-deal for half of the pot
  canJoinSvara(userId) {
    const sv = this.svara;
    const seat = this.seatOf(userId);
    return !!(this.phase === 'result' && sv && seat && !seat.leaving && !sv.ids.includes(userId)
      && seat.stack >= sv.joinCost + this.ante);
  }

  joinSvara(userId) {
    if (!this.canJoinSvara(userId)) throw new Error('Зараз не можна увійти в свару');
    const seat = this.seatOf(userId);
    if (!seat.isBot && this.handStart && !this.handStart.has(userId)) this.handStart.set(userId, seat.stack);
    seat.stack -= this.svara.joinCost;
    this.svara.pot += this.svara.joinCost;
    this.svara.ids.push(userId);
    this._changed();
  }

  _bumpBot() {
    if (this.phase === 'playing') return; // don't pull a bot out mid-hand
    const i = this.seats.findIndex((s) => s.isBot);
    if (i >= 0) this.seats.splice(i, 1);
  }

  _removeLeavers() {
    for (const s of this.seats.filter((x) => x.leaving)) {
      if (!s.isBot && this.handStart?.has(s.id)) this.leftStacks.set(s.id, s.stack);
      if (!s.isBot) this.wallet.give(s.id, s.stack, 'cash_out');
    }
    this.seats = this.seats.filter((s) => !s.leaving);
    if (this.humans.length === 0) { this.seats = []; this.chatLog = []; this.chatLast.clear(); } // bots leave an empty table
    if (this.seats.length < 2 && (this.phase === 'waiting' || this.phase === 'countdown')) {
      this._clearTimer();
      this.phase = 'waiting';
      this.svara = null;
    }
  }

  // ---------- hand lifecycle ----------
  _eligible() {
    return this.seats.filter((s) => !s.leaving && s.stack >= this.ante * MIN_ANTES);
  }

  _schedule() {
    if (this.phase !== 'waiting') return;
    if (this.autoBots && this.humans.length === 1 && this.seats.length === 1) {
      this._setTimer(() => {
        if (this.humans.length === 1 && this.seats.length === 1) { this.addBot(); this.addBot(); }
      }, 1500);
      return;
    }
    if (this._eligible().length < 2) return;
    this.phase = 'countdown';
    this._setTimer(() => this._startHand(), this.startDelayMs);
    this._changed();
  }

  _startHand() {
    let players;
    let opts = {};
    if (this.svara) {
      players = this.svara.ids.map((id) => this.seatOf(id)).filter((s) => s && !s.leaving);
      const pot = this.svara.pot;
      this.svara = null;
      if (players.length === 1) {
        players[0].stack += pot; // other svara players left — remaining one takes the pot
        this.lastResult = { type: 'win', winnerId: players[0].id, pot, showdown: false, reveal: [] };
        this._recordHistory(this.lastResult, null);
        return this._finishResult();
      }
      if (players.length === 0) return this._toWaiting();
      opts = { carryPot: pot, isSvara: true };
    } else {
      for (const s of this.seats) {
        if (s.isBot && s.stack < this.ante * MIN_ANTES) s.stack = this.ante * BUY_IN_ANTES; // bots rebuy
      }
      players = this._eligible();
      if (players.length < 2) return this._toWaiting();
      this.dealer = (this.dealer + 1) % players.length;
      players = [...players.slice(this.dealer), ...players.slice(0, this.dealer)];
      this.handStart = new Map(players.filter((s) => !s.isBot).map((s) => [s.id, s.stack]));
    }
    this.hand = new Hand({ seats: players.map((s) => ({ id: s.id, name: s.name, stack: s.stack })), ante: this.ante, ...opts });
    for (const s of players) if (s.isBot && this.rand() < 0.7) this.hand.look(s.id);
    this.phase = 'playing';
    this.lastResult = null;
    this._afterAction();
  }

  act(userId, action) {
    if (this.phase !== 'playing' || !this.hand) throw new Error('Зараз не ваш хід');
    this.hand.act(userId, action);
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
      if (h.result.type === 'svara') {
        this.svara = { ids: [...h.result.svaraIds], origIds: [...h.result.svaraIds], pot: h.result.pot,
          joinCost: Math.ceil(h.result.pot / 2) };
      } else this._recordHistory(h.result, h);
      return this._finishResult();
    }
    const cur = h.currentPlayer();
    const seat = this.seatOf(cur.id);
    if (!seat || seat.leaving) {
      h.forceFold(cur.id);
      return this._afterAction();
    }
    if (seat.isBot) {
      const [a, b] = this.botDelayMs;
      this._setTimer(() => {
        let view = h.view(cur.id);
        let me = view.players.find((p) => p.id === cur.id);
        if (me.blind && botWantsToLook(view, this.rand)) {
          h.look(cur.id);
          view = h.view(cur.id);
          me = view.players.find((p) => p.id === cur.id);
        }
        const decision = me.blind ? botBlindDecision(view, this.rand) : botDecision(view, me, this.rand);
        try { h.act(cur.id, decision); } catch { h.act(cur.id, { type: 'call' }); }
        this._afterAction();
      }, a + Math.random() * (b - a));
    } else {
      this._setTimer(() => {
        h.forceFold(cur.id);
        this._afterAction();
      }, this.turnMs);
    }
    this._changed();
  }

  // one history line per finished hand (a svara chain counts as one hand) for every human who played it
  _recordHistory(result, hand) {
    if (!this.handStart || typeof this.wallet.recordHand !== 'function') return;
    for (const [id, before] of this.handStart) {
      const seat = this.seatOf(id);
      const hp = hand?.players.find((p) => p.id === id);
      const after = seat ? seat.stack : this.leftStacks.get(id) ?? before;
      const payout = (result.payouts || []).find((x) => x.id === id);
      const won = payout ? payout.amount > 0 : result.winnerId === id;
      let combo = null;
      if (hp?.cards) { try { combo = scoreHand(hp.cards, hand.rules).label; } catch { /* ignore */ } }
      this.wallet.recordHand(id, { ts: Date.now(), game: this.game, table: this.name, private: this.isPrivate,
        ante: this.ante, delta: after - before, won, folded: !!hp?.folded, combo });
    }
    this.handStart = null;
    this.leftStacks.clear();
  }

  _finishResult() {
    this.phase = 'result';
    if (this.svara) {
      for (const s of this.seats) {
        if (s.isBot && this.canJoinSvara(s.id) && this.rand() < 0.15) this.joinSvara(s.id);
      }
    }
    this._changed();
    this._setTimer(() => {
      this.hand = null;
      // top up humans who ran low, from their wallet
      for (const s of this.humans) {
        if (!s.leaving && s.stack < this.ante * MIN_ANTES) {
          if (this.wallet.blocked?.(s.id)) { s.leaving = true; continue; }   // a daily limit or a pause: no automatic top-up
          const add = this.wallet.take(s.id, this.ante * BUY_IN_ANTES - s.stack, 'rebuy');
          s.stack += add;
          if (this.handStart?.has(s.id)) this.handStart.set(s.id, this.handStart.get(s.id) + add); // a top-up isn't a win
        }
      }
      this._removeLeavers();
      if (this.svara) {
        this.phase = 'countdown';
        this._setTimer(() => this._startHand(), 1500);
        this._changed();
        return;
      }
      this._toWaiting();
    }, this.svara ? this.svaraJoinMs : this.resultMs);
  }

  _toWaiting() {
    this.hand = null;
    this.phase = 'waiting';
    this._changed();
    this._schedule();
  }

  // ---------- timers & views ----------
  _setTimer(fn, ms) {
    this._clearTimer();
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deadline = null;
      try { fn(); } catch (e) { console.error('table timer error', e); }
    }, ms);
  }

  _clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  _changed() {
    if (this.onChange) this.onChange(this);
  }

  view(userId) {
    const hv = this.hand ? this.hand.view(userId) : null;
    return {
      id: this.id,
      game: this.game,
      name: this.name,
      ante: this.ante,
      maxSeats: this.maxSeats,
      phase: this.phase,
      deadline: this.deadline,
      serverNow: Date.now(),
      turnMs: this.turnMs,
      svaraNext: this.svara ? { ids: this.svara.ids, origIds: this.svara.origIds, pot: this.svara.pot,
        joinCost: this.svara.joinCost, canJoin: this.canJoinSvara(userId) } : null,
      private: this.isPrivate,
      code: this.code,
      inviteLink: this.inviteLink,
      seats: this.seats.map((s) => ({ id: s.id, name: s.name, isBot: s.isBot, stack: s.stack })),
      hand: hv,
      result: this.phase === 'result' ? this.lastResult : null,
      meId: userId,
    };
  }

  destroy() {
    this._clearTimer();
  }
}

module.exports = { CHAT_MAX, CHAT_GAP_MS, Table, BUY_IN_ANTES, MIN_ANTES };
