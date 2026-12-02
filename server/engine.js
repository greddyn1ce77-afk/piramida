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
// Classic Seka betting (prototype):
//  * everyone pays the ante (except in a «свара» re-deal, where the pot carries over);
//  * play goes round in circles. On your turn you either
//      - «Пас» (fold),
//      - «Підтримати» — put in the current stake again,
//      - «Підняти» — put in more, which becomes the new stake,
//      - «Вскритися» — pay the stake and compare cards with the previous player still in the hand:
//        the server compares, the weaker hand is out (on a tie the one who asked loses) and nobody sees
//        the other's cards. With only two players left this is the final showdown: both hands are shown
//        to everyone, and a tie there is a «свара».
//    There is no automatic showdown: the hand goes on until one player is left;
//  * «в темну»: a player who has not looked at their cards pays HALF. The server does not send a blind
//    player their own cards until they look;
//  * a player who can't afford the stake can still call or «вскритися» with everything they have
//    (all-in); they are then skipped, and side pots settle the pot fairly at the end.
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
    this.carryPot = carryPot;
    this.pot = carryPot;
    this.log = [];
    this.result = null;
    this.lastReveal = null;
    this.circle = 1;

    const deck = shuffledDeck(seed);
    this.players = seats.map((s, i) => ({
      id: s.id,
      name: s.name,
      stack: s.stack,
      cards: deck.slice(i * 3, i * 3 + 3),
      contrib: 0,      // chips put in during betting
      total: 0,        // all chips put in this hand (ante + betting) — for side pots
      blind: startBlind,
      folded: false,
      allIn: false,
      acted: false,
    }));

    if (!isSvara) {
      for (const p of this.players) {
        const a = Math.min(ante, p.stack);
        p.stack -= a;
        p.total += a;
        this.pot += a;
        if (p.stack === 0) p.allIn = true;
      }
    }
    this.stake = ante;
    this.turn = -1;
    if (!this._checkEnd()) this._moveTurn(false);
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

  cost(p, level) {
    return p.blind ? Math.ceil(level / 2) : level;
  }

  // previous player (counter-clockwise) who is still in the hand
  _prevActive(p) {
    const n = this.players.length;
    const i = this.players.indexOf(p);
    for (let k = 1; k < n; k++) {
      const q = this.players[(i - k + n) % n];
      if (!q.folded) return q;
    }
    return null;
  }

  legalActions(playerId) {
    const p = this.currentPlayer();
    if (!p || p.id !== playerId) return null;
    const fullCall = this.cost(p, this.stake);
    const callCost = Math.min(fullCall, p.stack);
    const short = p.stack <= fullCall;
    const target = this._prevActive(p);
    const affordLevel = p.blind ? p.stack * 2 : p.stack;
    const minTo = this.stake + this.minRaise;
    const maxTo = Math.min(this.stake + this.maxRaise, Math.floor(affordLevel / this.ante) * this.ante);
    const canRaise = !short && minTo <= maxTo;
    return {
      stake: this.stake,
      blind: p.blind,
      short,                          // can't afford a full call: call / reveal goes all-in
      callCost,
      canRaise,
      raiseMin: minTo,                // "raise to" stake levels
      raiseMax: canRaise ? maxTo : minTo,
      raiseMinCost: this.cost(p, minTo),
      raiseMaxCost: this.cost(p, canRaise ? maxTo : minTo),
      canReveal: !!(target && target.acted),
      revealCost: callCost,
      revealTargetId: target ? target.id : null,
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
      this._pay(p, legal.callCost);
      this.log.push({ id: p.id, type: 'call', amount: legal.callCost });
    } else if (action.type === 'raise') {
      if (!legal.canRaise) throw new Error('raise not allowed');
      const to = Math.floor(Number(action.to));
      if (!(to >= legal.raiseMin && to <= legal.raiseMax)) throw new Error('bad raise amount');
      this._pay(p, this.cost(p, to));
      this.stake = to;
      this.log.push({ id: p.id, type: 'raise', to });
    } else if (action.type === 'reveal') {
      if (!legal.canReveal) throw new Error('reveal not allowed');
      this._pay(p, legal.revealCost);
      p.acted = true;
      this._reveal(p, this.players.find((x) => x.id === legal.revealTargetId));
    } else {
      throw new Error('unknown action');
    }
    p.acted = true;
    if (!this._checkEnd()) this._moveTurn(true);
  }

  // Fold a player outside of their turn (left the table / disconnected).
  forceFold(playerId) {
    if (this.finished) return;
    const p = this.players.find((x) => x.id === playerId);
    if (!p || p.folded) return;
    if (this.currentPlayer().id === playerId) return this.act(playerId, { type: 'fold' });
    p.folded = true;
    this.log.push({ id: p.id, type: 'fold' });
    this._checkEnd();
  }

  _pay(p, amount) {
    p.stack -= amount;
    p.contrib += amount;
    p.total += amount;
    this.pot += amount;
    if (p.stack === 0) p.allIn = true;
  }

  _reveal(a, b) {
    // Online, nobody is shown the other's cards in a mid-hand «вскриття»: the player who drops out
    // could pass them on to a friend still at the table. The server compares and announces who is out.
    const sa = scoreHand(a.cards, this.rules);
    const sb = scoreHand(b.cards, this.rules);
    const nf = this.active;
    if (nf.length === 2) {
      // final showdown between the last two
      this.log.push({ id: a.id, type: 'reveal', target: b.id, final: true });
      if (nf.some((p) => p.allIn)) return this._settleSidePots();
      if (sa.points === sb.points) return this._svara([a, b]);
      return this._win(sa.points > sb.points ? a : b, true);
    }
    const loser = sa.points > sb.points ? b : a; // tie → the one who asked loses
    loser.folded = true;
    this.lastReveal = { byId: a.id, targetId: b.id, loserId: loser.id, seq: this.log.length };
    this.log.push({ id: a.id, type: 'reveal', target: b.id, loser: loser.id });
  }

  // Ends the hand if it's decided. Returns true when finished.
  _checkEnd() {
    if (this.finished) return true;
    const nf = this.active;
    if (nf.length === 1) {
      this._win(nf[0], false);
      return true;
    }
    if (nf.filter((p) => !p.allIn).length <= 1) {
      // nobody left to bet against: open everyone still in
      this._settleSidePots();
      return true;
    }
    return false;
  }

  _moveTurn(fromCurrent) {
    const n = this.players.length;
    let i = this.turn;
    for (let k = 0; k < n; k++) {
      i = (i + 1) % n;
      if (fromCurrent && i === 0) this.circle++;
      const q = this.players[i];
      if (!q.folded && !q.allIn) { this.turn = i; return; }
    }
  }

  _revealList(players) {
    return players.map((p) => ({ id: p.id, cards: p.cards, blind: p.blind, ...scoreHand(p.cards, this.rules) }));
  }

  _svara(players) {
    this.result = { type: 'svara', pot: this.pot, svaraIds: players.map((w) => w.id),
      reveal: this._revealList(players), seed: this.seed };
  }

  _win(winner, showdown) {
    winner.stack += this.pot;
    const reveal = showdown ? this._revealList(this.active) : [];
    this.result = { type: 'win', winnerId: winner.id, pot: this.pot, payouts: [{ id: winner.id, amount: this.pot }],
      showdown, reveal, seed: this.seed };
  }

  // Showdown when all-in players are involved: classic side pots, ties split.
  _settleSidePots() {
    const nf = this.active;
    const pts = new Map(nf.map((p) => [p.id, scoreHand(p.cards, this.rules).points]));
    const payouts = new Map();
    const add = (id, n) => payouts.set(id, (payouts.get(id) || 0) + n);
    const split = (ids, amount) => {
      const share = Math.floor(amount / ids.length);
      let rem = amount - share * ids.length;
      for (const id of ids) { add(id, share + (rem > 0 ? 1 : 0)); if (rem > 0) rem--; }
    };
    const levels = [...new Set(nf.map((p) => p.total))].sort((x, y) => x - y);
    let prev = 0, distributed = 0, firstWinners = null, lastWinners = null;
    for (const L of levels) {
      let layer = 0;
      for (const p of this.players) layer += Math.min(p.total, L) - Math.min(p.total, prev);
      const elig = nf.filter((p) => p.total >= L);
      const best = Math.max(...elig.map((p) => pts.get(p.id)));
      const ws = elig.filter((p) => pts.get(p.id) === best).map((p) => p.id);
      firstWinners = firstWinners || ws;
      lastWinners = ws;
      split(ws, layer);
      distributed += layer;
      prev = L;
    }
    const foldedExcess = this.players.reduce((acc, p) => acc + Math.max(0, p.total - prev), 0);
    split(lastWinners, foldedExcess);
    split(firstWinners, this.pot - distributed - foldedExcess); // carried-over svara pot
    for (const [id, amount] of payouts) this.players.find((p) => p.id === id).stack += amount;
    const list = [...payouts].map(([id, amount]) => ({ id, amount })).sort((x, y) => y.amount - x.amount);
    this.result = { type: 'win', winnerId: list[0].id, pot: this.pot, payouts: list, showdown: true,
      reveal: this._revealList(nf), seed: this.seed };
  }

  // What a given player is allowed to see. A blind player does not get their own cards.
  view(playerId) {
    const revealed = new Map((this.result?.reveal || []).map((r) => [r.id, r]));
    return {
      pot: this.pot,
      ante: this.ante,
      stake: this.stake,
      circle: this.circle,
      isSvara: this.isSvara,
      seedHash: this.seedHash,
      turnId: this.currentPlayer()?.id ?? null,
      lastReveal: this.lastReveal,
      players: this.players.map((p) => {
        const r = revealed.get(p.id);
        const visible = (p.id === playerId && !p.blind) || !!r;
        return {
          id: p.id,
          stack: p.stack,
          contrib: p.contrib,
          blind: p.blind,
          folded: p.folded,
          allIn: p.allIn,
          cards: visible ? p.cards : null,
          score: visible ? pick(scoreHand(p.cards, this.rules)) : null,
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
  makeDeck, shuffledDeck, newSeed, seedHash, scoreHand, Hand, seededRandInt,
};
