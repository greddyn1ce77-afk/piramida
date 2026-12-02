// «21» (Очко з банкіром): engine for one hand. Pure logic, no I/O — OchkoTable drives it.
//
// Rules (agreed with the product owner):
//  - 36-card deck, 6–10 at face value, J/Q/K = 10, ace = 11 (never reduced).
//  - Two aces dealt = «золоте очко» (pays 2:1), ace + a 10-point card = «блекджек» (pays 3:2).
//  - Everybody except the banker bets min..max, gets 2 cards (hidden from the others) and plays
//    «Взяти» / «Досить» in seat order. More than 21 = bust, the bet is lost at once.
//  - The banker plays last; then every live player is compared with the banker.
//    Higher wins 1:1, a tie goes to the banker, a banker bust pays everyone still in.
//  - A banker natural (golden / blackjack) ends the hand at once: only a higher natural can beat it.
//  - The banker's stack backs the bets: max bet is capped so that he can cover 2:1 on every player.
'use strict';
const { shuffledDeck, newSeed, seedHash, VALUE } = require('./engine');

const MAX_BET_ANTES = 20;

function pointsWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'очко';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'очки';
  return 'очок';
}

// rank: 3 golden, 2 blackjack, 1 ordinary (compare by points), 0 bust
function handInfo(cards) {
  const points = cards.reduce((s, c) => s + VALUE[c.slice(0, -1)], 0);
  const aces = cards.filter((c) => c.startsWith('A')).length;
  if (cards.length === 2 && aces === 2) return { kind: 'golden', rank: 3, points: 21, label: 'Золоте очко' };
  if (cards.length === 2 && points === 21) return { kind: 'blackjack', rank: 2, points: 21, label: 'Блекджек' };
  if (points > 21) return { kind: 'bust', rank: 0, points, label: `Перебір (${points})` };
  return { kind: 'points', rank: 1, points, label: `${points} ${pointsWord(points)}` };
}

// extra winnings on top of the returned bet
function winAmount(info, bet) {
  if (info.kind === 'golden') return bet * 2;
  if (info.kind === 'blackjack') return Math.floor(bet * 1.5);
  return bet;
}

class OchkoHand {
  constructor({ seats, bankerId, ante, seed = newSeed(), deck = null, maxBetAntes = MAX_BET_ANTES }) {
    this.ante = ante;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.deck = deck ? [...deck] : shuffledDeck(seed);
    this.pos = 0;
    this.players = seats.map((s) => ({
      id: s.id, name: s.name, stack: s.stack, bet: 0, cards: [],
      isBanker: s.id === bankerId, status: s.id === bankerId ? 'banker' : 'betting',
    }));
    this.banker = this.players.find((p) => p.isBanker);
    if (!this.banker) throw new Error('banker must sit at the table');
    // players in turn order: clockwise from the banker's left
    const bi = this.players.indexOf(this.banker);
    this.order = [...this.players.slice(bi + 1), ...this.players.slice(0, bi)];
    const n = this.order.length;
    const cover = Math.floor(this.banker.stack / (2 * n) / ante) * ante;
    this.minBet = ante;
    this.maxBet = Math.max(ante, Math.min(maxBetAntes * ante, cover));
    for (const p of this.order) if (p.stack < ante) p.status = 'skipped'; // can't afford the minimum
    this.phase = 'betting';
    this.turnId = null;
    this.finished = false;
    this.result = null;
    if (!this.order.some((p) => p.status === 'betting')) this._deal();
  }

  get(id) {
    return this.players.find((p) => p.id === id);
  }

  maxFor(p) {
    return Math.min(this.maxBet, Math.floor(p.stack / this.ante) * this.ante);
  }

  _draw() {
    if (this.pos >= this.deck.length) throw new Error('deck exhausted');
    return this.deck[this.pos++];
  }

  // ---------- betting ----------
  bet(id, amount) {
    const p = this.get(id);
    if (this.phase !== 'betting' || !p || p.status !== 'betting') throw new Error('Зараз не можна ставити');
    if (!Number.isInteger(amount) || amount % this.ante !== 0 || amount < this.minBet || amount > this.maxFor(p)) {
      throw new Error('Неприпустима ставка');
    }
    p.stack -= amount;
    p.bet = amount;
    p.status = 'bet';
    this._maybeDeal();
  }

  skip(id) {
    const p = this.get(id);
    if (this.phase !== 'betting' || !p || p.status !== 'betting') return;
    p.status = 'skipped';
    this._maybeDeal();
  }

  closeBetting() {
    if (this.phase !== 'betting') return;
    for (const p of this.order) if (p.status === 'betting') p.status = 'skipped';
    this._deal();
  }

  _maybeDeal() {
    if (!this.order.some((p) => p.status === 'betting')) this._deal();
  }

  _deal() {
    const bettors = this.order.filter((p) => p.status === 'bet');
    if (bettors.length === 0) {
      this.finished = true;
      this.phase = 'done';
      this.result = { type: 'cancel', seed: this.seed };
      return;
    }
    for (let round = 0; round < 2; round++) {
      for (const p of bettors) p.cards.push(this._draw());
      this.banker.cards.push(this._draw());
    }
    this.phase = 'playing';
    for (const p of bettors) p.status = handInfo(p.cards).rank >= 2 ? 'natural' : 'playing';
    if (handInfo(this.banker.cards).rank >= 2) return this._settle(); // banker natural ends the hand
    this._advance();
  }

  // ---------- play ----------
  _advance() {
    const next = this.order.find((p) => p.status === 'playing');
    if (next) { this.turnId = next.id; return; }
    const live = this.order.some((p) => p.status === 'stand' || p.status === 'natural');
    if (!live || handInfo(this.banker.cards).points >= 21) return this._settle();
    this.turnId = this.banker.id;
  }

  act(id, action) {
    if (this.phase !== 'playing' || id !== this.turnId) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    if (action.type === 'hit') {
      p.cards.push(this._draw());
      const info = handInfo(p.cards);
      if (info.kind === 'bust') {
        if (p.isBanker) return this._settle();
        p.status = 'bust';
        return this._advance();
      }
      if (info.points === 21) return this._stand(p);
      return; // still this player's turn
    }
    if (action.type === 'stand') return this._stand(p);
    throw new Error('Невідома дія');
  }

  _stand(p) {
    if (p.isBanker) return this._settle();
    p.status = 'stand';
    this._advance();
  }

  // timeout / player left: bet phase → sit out; play phase → banker plays by the house rule, others stand
  forceAct(id) {
    if (this.phase === 'betting') return this.skip(id);
    if (this.phase !== 'playing' || id !== this.turnId) return;
    const p = this.get(id);
    if (p.isBanker && handInfo(p.cards).points < 17) return this.act(id, { type: 'hit' });
    this.act(id, { type: 'stand' });
  }

  // ---------- settlement ----------
  _settle() {
    const b = this.banker;
    const bi = handInfo(b.cards);
    const bettors = this.order.filter((p) => p.bet > 0);
    const rows = bettors.map((p) => {
      const info = handInfo(p.cards);
      let win = 0;
      if (p.status !== 'bust') {
        if (bi.kind === 'bust') win = winAmount(info, p.bet);
        else if (info.rank > bi.rank || (info.rank === 1 && bi.rank === 1 && info.points > bi.points)) win = winAmount(info, p.bet);
      }
      return { p, info, win };
    });
    // the banker's stack plus the lost bets is the pool the winners are paid from
    let pool = b.stack;
    for (const r of rows) if (r.win === 0) pool += r.p.bet;
    const out = [];
    for (const r of rows) {
      let delta;
      let outcome;
      if (r.win > 0) {
        const pay = Math.min(r.win, pool);
        pool -= pay;
        r.p.stack += r.p.bet + pay;
        delta = pay;
        outcome = 'win';
      } else {
        delta = -r.p.bet;
        outcome = r.p.status === 'bust' ? 'bust' : 'lose';
      }
      out.push({ id: r.p.id, bet: r.p.bet, outcome, delta, cards: [...r.p.cards], label: r.info.label, points: r.info.points });
    }
    const bankerDelta = pool - b.stack;
    b.stack = pool;
    this.phase = 'done';
    this.turnId = null;
    this.finished = true;
    this.result = {
      type: 'settled', bankerId: b.id, rows: out, seed: this.seed,
      banker: { id: b.id, cards: [...b.cards], label: bi.label, points: bi.points, delta: bankerDelta },
    };
  }

  // ---------- view ----------
  view(playerId) {
    const done = this.finished;
    const me = this.get(playerId);
    const players = this.players.map((p) => {
      const mine = p.id === playerId;
      const show = mine || done;
      const info = p.cards.length ? handInfo(p.cards) : null;
      return {
        id: p.id, isBanker: p.isBanker, bet: p.bet, stack: p.stack, status: p.status, count: p.cards.length,
        cards: show ? [...p.cards] : p.cards.map(() => null),
        score: show && info ? { points: info.points, label: info.label, kind: info.kind } : null,
      };
    });
    let legal = null;
    if (me && !done) {
      if (this.phase === 'betting' && me.status === 'betting') {
        legal = { canBet: true, minBet: this.minBet, maxBet: this.maxFor(me), step: this.ante, canSkip: true };
      } else if (this.phase === 'playing' && this.turnId === playerId) {
        legal = { canHit: true, canStand: true };
      }
    }
    return {
      game: 'ochko', phase: this.phase, bankerId: this.banker.id, minBet: this.minBet, maxBet: this.maxBet,
      seedHash: this.seedHash, turnId: this.turnId, pot: this.players.reduce((s, p) => s + p.bet, 0),
      players, legal, result: this.result,
    };
  }
}

// ---------- bots ----------
function botBet(hand, p, rand) {
  const choices = [1, 1, 1, 2, 3];
  const k = choices[Math.floor(rand() * choices.length)];
  const max = hand.maxFor(p);
  return Math.max(hand.minBet, Math.min(max, k * hand.ante));
}

function botMove(hand, id, rand) {
  const p = hand.get(id);
  const pts = handInfo(p.cards).points;
  if (p.isBanker) return pts < 17 ? 'hit' : 'stand';
  if (pts <= 15) return 'hit';
  if (pts === 16) return rand() < 0.4 ? 'hit' : 'stand';
  return 'stand';
}

module.exports = { OchkoHand, handInfo, winAmount, botBet, botMove, MAX_BET_ANTES };
