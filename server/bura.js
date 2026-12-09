// «Бура»: engine for one deal of the two-player game (first to 31 points wins). Pure logic, no I/O — BuraTable drives it.
//
// Rules (agreed with the product owner: classic 1×1, 36 cards, same money flow as the other tables):
//  - 36 cards, 3 each, the bottom card of the deck shows the trump suit and is drawn last.
//  - Card strength inside a suit: 6 < 7 < 8 < 9 < J < Q < K < 10 < A. Points: A 11, 10 10, K 4, Q 3, J 2, the rest 0.
//  - The leader plays 1–3 cards of ONE suit. The other player answers with the same number of cards.
//    He wins the trick if every led card is beaten by a different card of his: a higher card of the same suit
//    or any trump over a non-trump. Otherwise he throws any cards face down and the leader takes the trick.
//  - The trick winner collects the points of all cards of the trick, draws first and leads next.
//  - The first to collect 31 points wins the deal at once (the total in the deck is 120, so someone always does).
//  - Combos in the first hand, checked at the deal only: Москва (three aces) > Бура (three trumps) >
//    Молодка (three cards of one non-trump suit). The better combo wins at once; equal combos fall back to the
//    points in hand, a complete tie plays on.
//  - Chips: both put the ante in the pot, the winner takes it all, nothing is taken as a fee.
'use strict';
const { shuffledDeck, newSeed, seedHash } = require('./engine');

const ORDER = ['6', '7', '8', '9', 'J', 'Q', 'K', '10', 'A'];
const POINTS = { A: 11, 10: 10, K: 4, Q: 3, J: 2 };
const HAND = 3;
const WIN_POINTS = 31;
const COMBOS = { moskva: { rank: 3, name: 'Москва' }, bura: { rank: 2, name: 'Бура' }, molodka: { rank: 1, name: 'Молодка' } };

const rankOf = (c) => c.slice(0, -1);
const suitOf = (c) => c.slice(-1);
const strength = (c) => ORDER.indexOf(rankOf(c));
const pts = (c) => POINTS[rankOf(c)] || 0;
const sumPts = (cards) => cards.reduce((s, c) => s + pts(c), 0);

// does `card` beat `target` with this trump?
function beats(card, target, trump) {
  if (suitOf(card) === suitOf(target)) return strength(card) > strength(target);
  return suitOf(card) === trump && suitOf(target) !== trump;
}

// can `resp` answer `lead` card for card (every led card beaten by a different card)?
function covers(lead, resp, trump) {
  if (lead.length !== resp.length) return false;
  const used = new Set();
  const go = (i) => {
    if (i === lead.length) return true;
    for (let j = 0; j < resp.length; j++) {
      if (used.has(j) || !beats(resp[j], lead[i], trump)) continue;
      used.add(j);
      if (go(i + 1)) return true;
      used.delete(j);
    }
    return false;
  };
  return go(0);
}

// the best combo of a 3-card hand: { key, rank, name } or null
function comboOf(cards, trump) {
  if (cards.length !== HAND) return null;
  if (cards.every((c) => rankOf(c) === 'A')) return { key: 'moskva', ...COMBOS.moskva };
  if (cards.every((c) => suitOf(c) === trump)) return { key: 'bura', ...COMBOS.bura };
  if (new Set(cards.map(suitOf)).size === 1) return { key: 'molodka', ...COMBOS.molodka };
  return null;
}

// all k-card subsets of a list
function subsets(list, k) {
  const out = [];
  const go = (start, cur) => {
    if (cur.length === k) { out.push([...cur]); return; }
    for (let i = start; i < list.length; i++) { cur.push(list[i]); go(i + 1, cur); cur.pop(); }
  };
  go(0, []);
  return out;
}

class BuraHand {
  constructor({ seats, ante, seed = newSeed(), deck = null, firstId = null }) {
    if (seats.length !== 2) throw new Error('Бура: рівно два гравці');
    this.ante = ante;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.deck = deck ? [...deck] : shuffledDeck(seed);
    this.trumpCard = this.deck[this.deck.length - 1];
    this.trump = suitOf(this.trumpCard);
    this.players = seats.map((s) => ({ id: s.id, name: s.name, stack: s.stack - ante, cards: [], pts: 0, tricks: 0 }));
    this.pot = ante * 2;
    this.finished = false;
    this.result = null;
    this.trick = null;   // { leadId, lead } while the second player has to answer
    this.last = null;    // the previous trick for the table to show
    for (let i = 0; i < HAND; i++) for (const p of this.players) p.cards.push(this.deck.shift());
    this.leaderId = firstId && this.get(firstId) ? firstId : this.players[0].id;
    this.phase = 'lead';
    this._actor = this.leaderId;
    this._checkCombos();
  }

  get(id) { return this.players.find((p) => p.id === id); }
  other(id) { return this.players.find((p) => p.id !== id); }
  get actorId() { return this.finished ? null : this._actor; }

  // ---------- combos at the deal ----------
  _checkCombos() {
    const [a, b] = this.players;
    const ca = comboOf(a.cards, this.trump);
    const cb = comboOf(b.cards, this.trump);
    if (!ca && !cb) return;
    let winner = null;
    let combo = null;
    if (ca && (!cb || ca.rank > cb.rank)) { winner = a; combo = ca; }
    else if (cb && (!ca || cb.rank > ca.rank)) { winner = b; combo = cb; }
    else {
      const sa = sumPts(a.cards);
      const sb = sumPts(b.cards);
      if (sa === sb) return; // identical combos with equal points: play on
      winner = sa > sb ? a : b;
      combo = ca;
    }
    this._settle(winner, 'combo', combo.name);
  }

  // ---------- actions ----------
  act(id, a) {
    if (this.finished) throw new Error('Гру завершено');
    switch (a.type) {
      case 'lead': return this.lead(id, a.cards || (a.card ? [a.card] : []));
      case 'respond': return this.respond(id, a.cards || (a.card ? [a.card] : []));
      default: throw new Error('Невідома дія');
    }
  }

  _pick(p, cards) {
    if (!Array.isArray(cards) || !cards.length || new Set(cards).size !== cards.length
      || !cards.every((c) => typeof c === 'string' && p.cards.includes(c))) throw new Error('Немає таких карт');
  }

  lead(id, cards) {
    if (this.phase !== 'lead' || this._actor !== id) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    this._pick(p, cards);
    if (cards.length > HAND) throw new Error('Можна ходити не більше ніж трьома картами');
    if (new Set(cards.map(suitOf)).size !== 1) throw new Error('Ходити можна лише картами однієї масті');
    p.cards = p.cards.filter((c) => !cards.includes(c));
    this.trick = { leadId: id, lead: [...cards] };
    this.phase = 'respond';
    this._actor = this.other(id).id;
  }

  respond(id, cards) {
    if (this.phase !== 'respond' || this._actor !== id) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    this._pick(p, cards);
    const need = this.trick.lead.length;
    if (cards.length !== need) throw new Error(`Потрібно відповісти ${need} ${need === 1 ? 'картою' : 'картами'}`);
    p.cards = p.cards.filter((c) => !cards.includes(c));
    const beat = covers(this.trick.lead, cards, this.trump);
    const winner = beat ? p : this.other(id);
    const lead = this.trick.lead;
    const points = sumPts(lead) + sumPts(cards);
    winner.pts += points;
    winner.tricks += 1;
    this.last = { leadId: this.trick.leadId, lead, resp: [...cards], beat, winnerId: winner.id, pts: points };
    this.trick = null;
    if (winner.pts >= WIN_POINTS) return this._settle(winner, 'points');
    // the winner draws first
    for (const q of [winner, this.other(winner.id)]) while (q.cards.length < HAND && this.deck.length) q.cards.push(this.deck.shift());
    if (this.players.every((q) => q.cards.length === 0)) {
      // cannot happen with 120 points in the deck, kept as a safety net
      const [a, b] = this.players;
      return this._settle(a.pts === b.pts ? null : a.pts > b.pts ? a : b, 'points');
    }
    this.leaderId = winner.id;
    this.phase = 'lead';
    this._actor = winner.id;
  }

  // the clock ran out / he left: the cheapest legal move
  forceAct(id) {
    if (this.finished || this._actor !== id) return;
    const p = this.get(id);
    const cheap = [...p.cards].sort((x, y) => this._val(x) - this._val(y));
    if (this.phase === 'lead') return this.lead(id, [cheap[0]]);
    return this.respond(id, cheap.slice(0, this.trick.lead.length));
  }

  _val(c) { return strength(c) + pts(c) * 2 + (suitOf(c) === this.trump ? 40 : 0); }

  // ---------- end of the deal ----------
  _settle(winner, reason, comboName = null) {
    const ante = this.ante;
    if (winner) {
      winner.stack += this.pot;
    } else {
      for (const p of this.players) p.stack += ante;
    }
    this.finished = true;
    this.phase = 'done';
    this._actor = null;
    this.result = {
      type: !winner ? 'draw' : reason === 'combo' ? 'combo' : 'win',
      winnerId: winner ? winner.id : null, combo: comboName, pot: this.pot, seed: this.seed,
      rows: this.players.map((p) => ({
        id: p.id, name: p.name, delta: winner ? (p.id === winner.id ? ante : -ante) : 0,
        pts: p.pts, tricks: p.tricks, cards: [...p.cards],
      })),
    };
  }

  // ---------- view ----------
  view(playerId) {
    const me = playerId;
    const turn = this.actorId;
    let legal = null;
    if (turn && turn === me) {
      legal = this.phase === 'lead'
        ? { role: 'lead', max: Math.min(HAND, this.get(me).cards.length) }
        : { role: 'respond', need: this.trick.lead.length };
    }
    const last = this.last && {
      ...this.last,
      // cards thrown face down stay hidden from the other player
      resp: this.last.beat || this.last.leadId !== me || this.finished ? this.last.resp : null,
      respCount: this.last.resp.length,
      pts: this.last.winnerId === me || this.finished ? this.last.pts : null, // face-down cards stay a secret
    };
    return {
      game: 'bura', phase: this.phase, seedHash: this.seedHash, trump: this.trump, trumpCard: this.trumpCard,
      deckCount: this.deck.length, leaderId: this.leaderId, turnId: turn, pot: this.pot, ante: this.ante,
      trick: this.trick ? { leadId: this.trick.leadId, lead: [...this.trick.lead] } : null,
      last,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, stack: p.stack, count: p.cards.length, tricks: p.tricks,
        pts: p.id === me || this.finished ? p.pts : null,
        cards: p.id === me || this.finished ? [...p.cards] : null,
      })),
      legal,
      result: this.result,
    };
  }
}

// ---------- bot ----------
function botMove(h, id, rand = Math.random) {
  const p = h.get(id);
  const tr = h.trump;
  const val = (c) => h._val(c);
  const sorted = [...p.cards].sort((a, b) => val(a) - val(b));
  if (h.phase === 'lead') {
    const plain = sorted.filter((c) => suitOf(c) !== tr);
    const pool = plain.length ? plain : sorted;
    const bySuit = new Map();
    for (const c of pool) bySuit.set(suitOf(c), [...(bySuit.get(suitOf(c)) || []), c]);
    const groups = [...bySuit.values()].filter((g) => g.length > 1);
    if (groups.length && rand() < 0.4) {
      const g = groups.sort((a, b) => sumPts(b) - sumPts(a))[0];
      return { type: 'lead', cards: g.slice(-Math.min(2, g.length)) };
    }
    // lead the strongest plain card, keep trumps for later
    const best = [...pool].sort((a, b) => val(b) - val(a))[0];
    return { type: 'lead', cards: [rand() < 0.15 ? pool[0] : best] };
  }
  const lead = h.trick.lead;
  const k = lead.length;
  const trickPts = sumPts(lead);
  const wins = subsets(p.cards, k).filter((s) => covers(lead, s, tr));
  const cost = (s) => s.reduce((t, c) => t + val(c), 0);
  if (wins.length) {
    const cheapest = wins.sort((a, b) => cost(a) - cost(b))[0];
    const burnsTrump = cheapest.some((c) => suitOf(c) === tr) && !lead.some((c) => suitOf(c) === tr);
    const worth = trickPts + sumPts(cheapest) >= (burnsTrump ? 9 : 4) || rand() < 0.35;
    if (worth) return { type: 'respond', cards: cheapest };
  }
  // throw the cheapest cards face down
  return { type: 'respond', cards: sorted.slice(0, k) };
}

module.exports = { BuraHand, botMove, beats, covers, comboOf, sumPts, ORDER, POINTS, HAND, WIN_POINTS };
