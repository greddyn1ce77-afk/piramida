// Blackjack against the house: engine for one round. Pure logic, no I/O — BlackjackTable drives it.
//
// Rules (agreed with the product owner):
//  - 4-deck shoe (52-card decks) shuffled for every round from a committed seed (provably fair).
//  - Everyone bets min..max before the deal, gets 2 face-up cards; the dealer gets one up, one hole card.
//  - 2-6..10 at face value, J/Q/K = 10, ace = 11 or 1. Two cards making 21 is a blackjack (pays 3:2).
//  - Actions: hit, stand, double (first two cards only: the bet doubles, one card, then stand).
//  - A dealer blackjack ends the round at once (player blackjacks push, everybody else loses).
//  - The dealer draws to 16 and stands on every 17 (soft 17 included); if everybody busted he doesn't draw.
//  - Win pays 1:1, push returns the bet, a dealer bust pays everyone still in. The house covers all payouts.
'use strict';
const { newSeed, seedHash, seededRandInt } = require('./engine');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const DECKS = 4;
const MAX_BET_ANTES = 20;

function shoe(seed, decks = DECKS) {
  const cards = [];
  for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) cards.push(r + s);
  const randInt = seededRandInt(seed);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function pointsWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'очко';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'очки';
  return 'очок';
}

const cardValue = (c) => {
  const r = c.slice(0, -1);
  return r === 'A' ? 11 : ['J', 'Q', 'K'].includes(r) ? 10 : Number(r);
};

function handInfo(cards) {
  let total = cards.reduce((s, c) => s + cardValue(c), 0);
  let aces = cards.filter((c) => c.startsWith('A')).length;
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  const soft = aces > 0 && total <= 21;
  if (cards.length === 2 && total === 21) return { kind: 'blackjack', points: 21, soft, label: 'Блекджек' };
  if (total > 21) return { kind: 'bust', points: total, soft: false, label: `Перебір (${total})` };
  return { kind: 'points', points: total, soft, label: `${total} ${pointsWord(total)}` };
}

class BlackjackHand {
  constructor({ seats, ante, seed = newSeed(), deck = null, maxBetAntes = MAX_BET_ANTES }) {
    if (seats.length < 1 || seats.length > 5) throw new Error('Блекджек: від 1 до 5 гравців');
    this.ante = ante;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.deck = deck ? [...deck] : shoe(seed);
    this.pos = 0;
    this.players = seats.map((s) => ({
      id: s.id, name: s.name, stack: s.stack, bet: 0, cards: [], status: 'betting', doubled: false,
    }));
    this.dealer = { cards: [], revealed: false };
    this.minBet = ante;
    this.maxBet = ante * maxBetAntes;
    for (const p of this.players) if (p.stack < ante) p.status = 'skipped';
    this.phase = 'betting';
    this.turnId = null;
    this.finished = false;
    this.result = null;
    if (!this.players.some((p) => p.status === 'betting')) this._deal();
  }

  get(id) { return this.players.find((p) => p.id === id); }
  maxFor(p) { return Math.min(this.maxBet, Math.floor(p.stack / this.ante) * this.ante); }

  _draw() {
    if (this.pos >= this.deck.length) throw new Error('deck exhausted');
    return this.deck[this.pos++];
  }

  // a player who sits down while bets are still open can join this very round
  addLatePlayer(seat) {
    if (this.phase !== 'betting' || this.get(seat.id) || this.players.length >= 5) return false;
    const p = { id: seat.id, name: seat.name, stack: seat.stack, bet: 0, cards: [], status: seat.stack >= this.ante ? 'betting' : 'skipped', doubled: false };
    this.players.push(p);
    return true;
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
    for (const p of this.players) if (p.status === 'betting') p.status = 'skipped';
    this._deal();
  }

  _maybeDeal() {
    if (!this.players.some((p) => p.status === 'betting')) this._deal();
  }

  _deal() {
    const bettors = this.players.filter((p) => p.status === 'bet');
    if (bettors.length === 0) {
      this.finished = true;
      this.phase = 'done';
      this.result = { type: 'cancel', seed: this.seed };
      return;
    }
    for (let round = 0; round < 2; round++) {
      for (const p of bettors) p.cards.push(this._draw());
      this.dealer.cards.push(this._draw());
    }
    for (const p of bettors) p.status = handInfo(p.cards).kind === 'blackjack' ? 'blackjack' : 'playing';
    this.phase = 'playing';
    // the dealer peeks: a blackjack ends the round before anybody acts
    if (handInfo(this.dealer.cards).kind === 'blackjack') {
      for (const p of bettors) if (p.status === 'playing') p.status = 'stand';
      return this._toDealer();
    }
    this._advance();
  }

  // ---------- play ----------
  _advance() {
    const next = this.players.find((p) => p.status === 'playing');
    if (next) { this.turnId = next.id; return; }
    this._toDealer();
  }

  _toDealer() {
    this.phase = 'dealer';
    this.turnId = null;
  }

  act(id, action) {
    if (this.phase !== 'playing' || id !== this.turnId) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    switch (action.type) {
      case 'hit': {
        p.cards.push(this._draw());
        const info = handInfo(p.cards);
        if (info.kind === 'bust') { p.status = 'bust'; return this._advance(); }
        if (info.points === 21) { p.status = 'stand'; return this._advance(); }
        return undefined; // still this player's turn
      }
      case 'stand':
        p.status = 'stand';
        return this._advance();
      case 'double': {
        if (p.cards.length !== 2) throw new Error('Подвоїти можна лише на перших двох картах');
        if (p.stack < p.bet) throw new Error('Не вистачає фішок, щоб подвоїти');
        p.stack -= p.bet;
        p.bet *= 2;
        p.doubled = true;
        p.cards.push(this._draw());
        p.status = handInfo(p.cards).kind === 'bust' ? 'bust' : 'stand';
        return this._advance();
      }
      default:
        throw new Error('Невідома дія');
    }
  }

  canDouble(id) {
    const p = this.get(id);
    return !!p && this.phase === 'playing' && this.turnId === id && p.cards.length === 2 && p.stack >= p.bet;
  }

  // timeout / player left: betting → sit out, play → stand
  forceAct(id) {
    if (this.phase === 'betting') return this.skip(id);
    if (this.phase !== 'playing' || id !== this.turnId) return;
    this.act(id, { type: 'stand' });
  }

  // ---------- dealer ----------
  // one step of the dealer's turn: first reveals the hole card, then draws one card at a time.
  // returns true when the round is settled
  dealerStep() {
    if (this.phase !== 'dealer') return this.finished;
    if (!this.dealer.revealed) {
      this.dealer.revealed = true;
      return false;
    }
    const live = this.players.some((p) => p.status === 'stand');
    const di = handInfo(this.dealer.cards);
    if (live && di.kind !== 'blackjack' && di.points < 17) {
      this.dealer.cards.push(this._draw());
      return false;
    }
    this._settle();
    return true;
  }

  _settle() {
    const di = handInfo(this.dealer.cards);
    const rows = [];
    for (const p of this.players.filter((x) => x.bet > 0)) {
      const info = handInfo(p.cards);
      let outcome;
      let delta;
      if (p.status === 'bust') { outcome = 'bust'; delta = -p.bet; }
      else if (info.kind === 'blackjack') {
        if (di.kind === 'blackjack') { outcome = 'push'; delta = 0; }
        else { outcome = 'blackjack'; delta = Math.floor(p.bet * 1.5); }
      } else if (di.kind === 'blackjack') { outcome = 'lose'; delta = -p.bet; }
      else if (di.kind === 'bust' || info.points > di.points) { outcome = 'win'; delta = p.bet; }
      else if (info.points === di.points) { outcome = 'push'; delta = 0; }
      else { outcome = 'lose'; delta = -p.bet; }
      p.stack += p.bet + delta; // the bet left the stack when it was placed
      rows.push({ id: p.id, bet: p.bet, outcome, delta, cards: [...p.cards], label: info.label, points: info.points, doubled: p.doubled });
    }
    this.finished = true;
    this.phase = 'done';
    this.turnId = null;
    this.result = {
      type: 'settled', seed: this.seed, rows,
      dealer: { cards: [...this.dealer.cards], label: di.label, points: di.points },
      houseDelta: -rows.reduce((s, r) => s + r.delta, 0),
    };
  }

  // ---------- view ----------
  view(playerId) {
    const dealerCards = this.dealer.cards.map((c, i) => (i === 1 && !this.dealer.revealed && !this.finished ? null : c));
    const shown = dealerCards.filter(Boolean);
    const di = shown.length ? handInfo(shown) : null;
    let legal = null;
    if (this.phase === 'betting') {
      const p = this.get(playerId);
      if (p && p.status === 'betting') legal = { canBet: true, minBet: this.minBet, maxBet: this.maxFor(p), step: this.ante, canSkip: true };
    } else if (this.phase === 'playing' && this.turnId === playerId) {
      legal = { canHit: true, canStand: true, canDouble: this.canDouble(playerId) };
    }
    return {
      game: 'blackjack', phase: this.phase, seedHash: this.seedHash, ante: this.ante,
      minBet: this.minBet, maxBet: this.maxBet, turnId: this.turnId,
      pot: this.players.reduce((s, p) => s + p.bet, 0),
      dealer: { cards: dealerCards, points: di ? (di.kind === 'blackjack' && !this.dealer.revealed && !this.finished ? cardValue(shown[0]) : di.points) : 0,
        label: di && (this.dealer.revealed || this.finished) ? di.label : null },
      players: this.players.map((p) => {
        const info = p.cards.length ? handInfo(p.cards) : null;
        return { id: p.id, bet: p.bet, stack: p.stack, status: p.status, doubled: p.doubled, cards: [...p.cards],
          score: info ? { points: info.points, label: info.label, kind: info.kind, soft: info.soft } : null };
      }),
      legal,
      result: this.result,
    };
  }
}

// ---------- bots ----------
function botBet(h, p, rand = Math.random) {
  const antes = Math.floor(p.stack / h.ante);
  const top = Math.max(1, Math.min(antes, 1 + Math.floor(rand() * 4)));
  return Math.min(top * h.ante, h.maxFor(p));
}

// simplified basic strategy
function botMove(h, id, rand = Math.random) {
  const p = h.get(id);
  const info = handInfo(p.cards);
  const up = cardValue(h.dealer.cards[0]);
  const t = info.points;
  if (h.canDouble(id) && !info.soft && (t === 11 || (t === 10 && up <= 9)) && rand() < 0.85) return 'double';
  if (info.soft) return t <= 17 || (t === 18 && up >= 9) ? 'hit' : 'stand';
  if (t <= 11) return 'hit';
  if (t >= 17) return 'stand';
  if (t === 12) return up >= 4 && up <= 6 ? 'stand' : 'hit';
  return up <= 6 ? 'stand' : 'hit';
}

module.exports = { BlackjackHand, botBet, botMove, handInfo, shoe, MAX_BET_ANTES };
