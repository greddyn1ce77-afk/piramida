// Seka game engine: deck, provably-fair shuffle, scoring, one hand of betting.
// Pure logic, no I/O — the table manager drives it.
'use strict';
const crypto = require('crypto');

const RANKS = ['6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C']; // ♠ ♥ ♦ ♣
const VALUE = { 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 10, Q: 10, K: 10, A: 11 };
const JOKER = '7C'; // «шаха» — трефова сімка

const RANK_NAME_PLURAL = {
  6: 'шістки', 7: 'сімки', 8: 'вісімки', 9: 'дев’ятки', 10: 'десятки',
  J: 'валети', Q: 'дами', K: 'королі', A: 'тузи',
};

const DEFAULT_RULES = {
  joker: true,          // 7♣ is wild
  threeSixes: 34,       // three sixes — the top hand
  threeAces: 33,        // three aces
  twoAces: 22,          // a pair of aces
};

function makeDeck() {
  return SUITS.flatMap((s) => RANKS.map((r) => r + s));
}

function parse(card) {
  return { r: card.slice(0, -1), s: card.slice(-1) };
}

// ---------- provably fair shuffle ----------
// The server commits to sha256(seed) before dealing and reveals the seed after the hand,
// so anyone can recompute the exact deck order.
function newSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function seedHash(seed) {
  return crypto.createHash('sha256').update(seed).digest('hex');
}

function seededRandInt(seed) {
  let counter = 0;
  let buf = Buffer.alloc(0);
  return function randInt(max) {
    const limit = Math.floor(0x100000000 / max) * max; // rejection sampling → no modulo bias
    for (;;) {
      if (buf.length < 4) {
        const block = crypto.createHmac('sha256', seed).update(String(counter++)).digest();
        buf = Buffer.concat([buf, block]);
      }
      const x = buf.readUInt32BE(0);
      buf = buf.subarray(4);
      if (x < limit) return x % max;
    }
  };
}

function shuffledDeck(seed) {
  const deck = makeDeck();
  const randInt = seededRandInt(seed);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// ---------- scoring ----------
function pointsWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'очко';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'очки';
  return 'очок';
}

function scorePlain(cards, rules) {
  const p = cards.map(parse);
  let best = { points: 0, label: '' };
  const consider = (points, label) => {
    if (points > best.points) best = { points, label };
  };

  if (p.length === 3 && p.every((c) => c.r === p[0].r)) {
    const r = p[0].r;
    const pts = r === '6' ? rules.threeSixes : r === 'A' ? rules.threeAces : 3 * VALUE[r];
    consider(pts, `Три ${RANK_NAME_PLURAL[r]}`);
  }
  if (p.filter((c) => c.r === 'A').length >= 2) consider(rules.twoAces, 'Два тузи');
  for (const s of SUITS) {
    const sum = p.filter((c) => c.s === s).reduce((acc, c) => acc + VALUE[c.r], 0);
    if (sum > 0) consider(sum, `${sum} ${pointsWord(sum)}`);
  }
  return best;
}

// Returns { points, label, jokerAs? }. The joker becomes whichever card scores best.
function scoreHand(cards, rules = DEFAULT_RULES) {
  if (!rules.joker || !cards.includes(JOKER)) return scorePlain(cards, rules);
  const others = cards.filter((c) => c !== JOKER);
  let best = { points: -1 };
  for (const sub of makeDeck()) {
    if (others.includes(sub)) continue;
    const s = scorePlain([...others, sub], rules);
    if (s.points > best.points) best = { ...s, jokerAs: sub };
  }
  return best;
}

// ---------- one hand ----------
// Rules of a hand (prototype):
//  * every player pays the ante (except in a «свара» re-deal, where the pot carries over);
//  * single continuous betting round: fold / call / raise, until everyone still in has matched;
//  * «в темну»: a player who has not looked at their cards pays HALF of every bet.
//    The server does not send a blind player their own cards until they choose to look;
//  * bets are tracked as a "level" (what an open player would have put in), so blind and open
//    players are compared fairly; chips actually paid are in `contrib`;
//  * nobody can raise the level above the shortest stack at the start — this avoids side pots;
//  * showdown: highest score wins; a tie starts a «свара» between the tied players.
class Hand {
  constructor({ seats, ante, maxRaiseMult = 10, seed = newSeed(), carryPot = 0, isSvara = false,
    rules = DEFAULT_RULES, startBlind = true }) {
    if (seats.length < 2) throw new Error('need at least 2 players');
    this.ante = ante;
    this.minRaise = ante;
    this.maxRaise = ante * maxRaiseMult;
    this.rules = rules;
    this.isSvara = isSvara;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.pot = carryPot;
    this.log = [];
    this.result = null;

    const deck = shuffledDeck(seed);
    this.players = seats.map((s, i) => ({
      id: s.id,
      name: s.name,
      stack: s.stack,
      cards: deck.slice(i * 3, i * 3 + 3),
      contrib: 0,     // chips actually put in during betting
      level: 0,       // bet level reached (open-player equivalent)
      blind: startBlind,
      folded: false,
      acted: false,
    }));

    if (!isSvara) {
      for (const p of this.players) {
        const a = Math.min(ante, p.stack);
        p.stack -= a;
        this.pot += a;
      }
    }
    this.cap = Math.min(...this.players.map((p) => p.stack));
    this.currentBet = Math.min(ante, this.cap);
    this.turn = 0;
    if (this.cap === 0) this._showdown();
  }

  get active() {
    return this.players.filter((p) => !p.folded);
  }

  get finished() {
    return this.result !== null;
  }

  currentPlayer() {
    return this.finished ? null : this.players[this.turn];
  }

  // chips needed to raise a player's level by `delta`
  cost(p, delta) {
    return p.blind ? Math.ceil(delta / 2) : delta;
  }

  legalActions(playerId) {
    const p = this.currentPlayer();
    if (!p || p.id !== playerId) return null;
    const minTo = this.currentBet + this.minRaise;
    const maxTo = Math.min(this.currentBet + this.maxRaise, this.cap);
    return {
      toCall: this.cost(p, this.currentBet - p.level),
      blind: p.blind,
      canRaise: minTo <= maxTo,
      raiseMin: minTo,   // "raise to" levels
      raiseMax: maxTo,
      raiseMinCost: this.cost(p, minTo - p.level),
      raiseMaxCost: this.cost(p, maxTo - p.level),
    };
  }

  // Look at your cards — ends blind play. Allowed at any moment, not only on your turn.
  look(playerId) {
    if (this.finished) return;
    const p = this.players.find((x) => x.id === playerId);
    if (!p || p.folded || !p.blind) return;
    p.blind = false;
    this.log.push({ id: p.id, type: 'look' });
  }

  act(playerId, action) {
    const legal = this.legalActions(playerId);
    if (!legal) throw new Error('not your turn');
    const p = this.currentPlayer();

    if (action.type === 'fold') {
      p.folded = true;
      this.log.push({ id: p.id, type: 'fold' });
    } else if (action.type === 'call') {
      this._pay(p, legal.toCall, this.currentBet);
      this.log.push({ id: p.id, type: 'call', amount: legal.toCall, blind: p.blind });
    } else if (action.type === 'raise') {
      if (!legal.canRaise) throw new Error('raise not allowed');
      const to = Math.floor(Number(action.to));
      if (!(to >= legal.raiseMin && to <= legal.raiseMax)) throw new Error('bad raise amount');
      this._pay(p, this.cost(p, to - p.level), to);
      this.currentBet = to;
      for (const o of this.players) if (o !== p) o.acted = false;
      this.log.push({ id: p.id, type: 'raise', to, blind: p.blind });
    } else {
      throw new Error('unknown action');
    }
    p.acted = true;
    this._advance();
  }

  // Fold a player outside of their turn (left the table / disconnected).
  forceFold(playerId) {
    if (this.finished) return;
    const p = this.players.find((x) => x.id === playerId);
    if (!p || p.folded) return;
    if (this.currentPlayer().id === playerId) return this.act(playerId, { type: 'fold' });
    p.folded = true;
    this.log.push({ id: p.id, type: 'fold' });
    const active = this.active;
    if (active.length === 1) return this._win(active[0], false);
    if (this._settled()) this._showdown();
  }

  _pay(p, amount, level) {
    p.stack -= amount;
    p.contrib += amount;
    p.level = level;
    this.pot += amount;
  }

  _settled() {
    return this.active.every((p) => p.acted && p.level === this.currentBet);
  }

  _advance() {
    const active = this.active;
    if (active.length === 1) return this._win(active[0], false);
    if (this._settled()) return this._showdown();
    do {
      this.turn = (this.turn + 1) % this.players.length;
    } while (this.players[this.turn].folded);
  }

  _showdown() {
    const scored = this.active.map((p) => ({ p, score: scoreHand(p.cards, this.rules) }));
    const top = Math.max(...scored.map((x) => x.score.points));
    const winners = scored.filter((x) => x.score.points === top).map((x) => x.p);
    const reveal = scored.map((x) => ({ id: x.p.id, cards: x.p.cards, blind: x.p.blind, ...x.score }));
    if (winners.length === 1) return this._win(winners[0], true, reveal);
    this.result = { type: 'svara', pot: this.pot, svaraIds: winners.map((w) => w.id), reveal, seed: this.seed };
  }

  _win(winner, showdown, reveal = []) {
    winner.stack += this.pot;
    this.result = { type: 'win', winnerId: winner.id, pot: this.pot, showdown, reveal, seed: this.seed };
  }

  // What a given player is allowed to see. A blind player does not get their own cards.
  view(playerId) {
    const revealed = new Map((this.result?.reveal || []).map((r) => [r.id, r]));
    return {
      pot: this.pot,
      ante: this.ante,
      currentBet: this.currentBet,
      cap: this.cap,
      isSvara: this.isSvara,
      seedHash: this.seedHash,
      turnId: this.currentPlayer()?.id ?? null,
      players: this.players.map((p) => {
        const r = revealed.get(p.id);
        const seesOwn = p.id === playerId && !p.blind;
        return {
          id: p.id,
          stack: p.stack,
          contrib: p.contrib,
          level: p.level,
          blind: p.blind,
          folded: p.folded,
          cards: seesOwn || r ? p.cards : null,
          score: r ? { points: r.points, label: r.label } : seesOwn ? pick(scoreHand(p.cards, this.rules)) : null,
        };
      }),
      legal: this.legalActions(playerId),
      result: this.result,
    };
  }
}

function pick(s) {
  return { points: s.points, label: s.label };
}

module.exports = {
  RANKS, SUITS, VALUE, JOKER, DEFAULT_RULES,
  makeDeck, shuffledDeck, newSeed, seedHash, scoreHand, Hand,
};
