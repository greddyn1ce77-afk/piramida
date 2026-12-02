// «Дурак»: engine for one game (one deal until somebody is the fool). Pure logic, no I/O — DurakTable drives it.
//
// Rules (agreed with the product owner):
//  - 36-card deck, 6 cards each, the bottom card of the deck shows the trump suit and is drawn last.
//  - Lowest trump in hand attacks first (nobody has one → the first seat).
//  - Podkidnoy: the attacker plays one or several cards of one rank, the defender beats each card
//    (same suit higher, or any trump over a non-trump) or takes. After the defender has beaten everything
//    the attackers (clockwise from the main one) may throw in cards whose rank is already on the table.
//    At most 6 cards on the table and never more unbeaten cards than the defender holds.
//  - Perevodnoy additionally lets the defender pass the attack to the next player with a card of the same rank,
//    as long as nothing is beaten yet and the next player holds enough cards.
//  - After a round everybody draws up to 6 (attackers first, the defender last). A player with no cards when
//    the deck is empty is out. The last one holding cards is the fool; nobody left = a draw.
//  - Chips: everybody puts the ante in the pot. The fool loses his ante, the others get theirs back plus an equal
//    share of the fool's ante (the remainder goes to whoever went out first). A draw refunds everybody.
'use strict';
const { RANKS, shuffledDeck, newSeed, seedHash } = require('./engine');

const HAND = 6;
const MAX_TABLE = 6;
const rankOf = (c) => c.slice(0, -1);
const suitOf = (c) => c.slice(-1);
const rv = (c) => RANKS.indexOf(rankOf(c));

// does `card` beat `target` with this trump?
function beats(card, target, trump) {
  if (suitOf(card) === suitOf(target)) return rv(card) > rv(target);
  return suitOf(card) === trump && suitOf(target) !== trump;
}

class DurakHand {
  constructor({ seats, ante, mode = 'podkidnoy', seed = newSeed(), deck = null }) {
    if (seats.length < 2 || seats.length > 6) throw new Error('Дурак: від 2 до 6 гравців');
    if (mode !== 'podkidnoy' && mode !== 'perevodnoy') throw new Error('Невідомий режим');
    this.ante = ante;
    this.mode = mode;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.deck = deck ? [...deck] : shuffledDeck(seed);
    this.trumpCard = this.deck[this.deck.length - 1];
    this.trump = suitOf(this.trumpCard);
    this.players = seats.map((s) => ({ id: s.id, name: s.name, stack: s.stack - ante, cards: [], out: false, place: null }));
    this.pot = ante * seats.length;
    this.discard = [];
    this.outOrder = [];
    for (let i = 0; i < HAND; i++) for (const p of this.players) p.cards.push(this.deck.shift());
    this.finished = false;
    this.result = null;
    this.phase = 'attack';
    // the lowest trump goes first
    let first = this.players[0];
    let best = 99;
    for (const p of this.players) {
      for (const c of p.cards) if (suitOf(c) === this.trump && rv(c) < best) { best = rv(c); first = p; }
    }
    this._startRound(first.id);
  }

  get(id) { return this.players.find((p) => p.id === id); }

  nextActive(id) {
    const n = this.players.length;
    const i = this.players.findIndex((p) => p.id === id);
    for (let k = 1; k <= n; k++) {
      const p = this.players[(i + k) % n];
      if (!p.out) return p;
    }
    return null;
  }

  get actorId() { return this.finished ? null : this._actor; }

  // ---------- round bookkeeping ----------
  _startRound(mainId) {
    this.mainId = mainId;
    this.defId = this.nextActive(mainId).id;
    this.table = [];
    this.phase = 'attack';
    this._actor = mainId;
    this.passes = new Set();
  }

  // attackers in clockwise order starting with the main one, not the defender, not out
  _attackers() {
    const n = this.players.length;
    const i = this.players.findIndex((p) => p.id === this.mainId);
    const out = [];
    for (let k = 0; k < n; k++) {
      const p = this.players[(i + k) % n];
      if (!p.out && p.id !== this.defId) out.push(p);
    }
    return out;
  }

  _tableRanks() {
    const s = new Set();
    for (const x of this.table) { s.add(rankOf(x.a)); if (x.d) s.add(rankOf(x.d)); }
    return s;
  }

  _undefended() { return this.table.filter((x) => !x.d).length; }

  _room() {
    const def = this.get(this.defId);
    return this.table.length < MAX_TABLE && this._undefended() < def.cards.length;
  }

  _canAdd(p) {
    if (p.out || p.id === this.defId || !p.cards.length || !this._room()) return false;
    const ranks = this._tableRanks();
    return p.cards.some((c) => ranks.has(rankOf(c)));
  }

  // first attacker (in clockwise order from index `from`) who has not passed and can still add a card
  _candidate(from) {
    const list = this._attackers();
    for (let k = 0; k < list.length; k++) {
      const p = list[(from + k) % list.length];
      if (!this.passes.has(p.id) && this._canAdd(p)) return p;
    }
    return null;
  }

  _indexAfter(id) {
    const list = this._attackers();
    const i = list.findIndex((p) => p.id === id);
    return i < 0 ? 0 : (i + 1) % list.length;
  }

  _nextAttackerOrEnd(from, defendedIfNone) {
    const c = this._candidate(from);
    if (c) { this._actor = c.id; return; }
    this._endRound(defendedIfNone);
  }

  // ---------- actions ----------
  act(id, a) {
    if (this.finished) throw new Error('Гру завершено');
    switch (a.type) {
      case 'attack': return this.attack(id, a.cards || (a.card ? [a.card] : []));
      case 'defend': return this.defend(id, a.card, a.target);
      case 'transfer': return this.transfer(id, a.card);
      case 'take': return this.take(id);
      case 'done': return this.done(id);
      default: throw new Error('Невідома дія');
    }
  }

  attack(id, cards) {
    if ((this.phase !== 'attack' && this.phase !== 'throwin') || this._actor !== id || id === this.defId) {
      throw new Error('Зараз не ваш хід');
    }
    const p = this.get(id);
    if (!Array.isArray(cards) || !cards.length || new Set(cards).size !== cards.length
      || !cards.every((c) => p.cards.includes(c))) throw new Error('Немає таких карт');
    if (this.table.length === 0) {
      if (new Set(cards.map(rankOf)).size !== 1) throw new Error('Першою атакою можна ходити лише картами одного номіналу');
    } else {
      const ranks = this._tableRanks();
      if (!cards.every((c) => ranks.has(rankOf(c)))) throw new Error('Підкидати можна лише карти з номіналами зі столу');
    }
    const def = this.get(this.defId);
    if (this.table.length + cards.length > MAX_TABLE || this._undefended() + cards.length > def.cards.length) {
      throw new Error('Забагато карт для захисника');
    }
    p.cards = p.cards.filter((c) => !cards.includes(c));
    for (const c of cards) this.table.push({ a: c, d: null });
    this.passes.clear();
    if (this.phase === 'attack') {
      this.phase = 'defend';
      this._actor = this.defId;
    } else {
      this._nextAttackerOrEnd(this._indexAfter(id), false);
    }
  }

  defend(id, card, target) {
    if (this.phase !== 'defend' || id !== this.defId) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    const pair = this.table.find((x) => x.a === target && !x.d);
    if (!pair) throw new Error('Цю карту вже побито');
    if (!p.cards.includes(card)) throw new Error('Немає такої карти');
    if (!beats(card, target, this.trump)) throw new Error('Ця карта не б’є');
    p.cards = p.cards.filter((c) => c !== card);
    pair.d = card;
    if (this.table.every((x) => x.d)) {
      if (p.cards.length === 0 || this.table.length >= MAX_TABLE) return this._endRound(true);
      this.phase = 'attack';
      this.passes.clear();
      this._nextAttackerOrEnd(0, true);
    }
  }

  take(id) {
    if (this.phase !== 'defend' || id !== this.defId) throw new Error('Зараз не ваш хід');
    this.phase = 'throwin';
    this.passes.clear();
    this._nextAttackerOrEnd(0, false);
  }

  done(id) {
    if ((this.phase !== 'attack' && this.phase !== 'throwin') || this._actor !== id || id === this.defId) {
      throw new Error('Зараз не ваш хід');
    }
    if (this.table.length === 0) throw new Error('Потрібно ходити');
    this.passes.add(id);
    this._nextAttackerOrEnd(this._indexAfter(id), this.phase === 'attack');
  }

  // can the defender pass the attack on (ignoring which card)?
  canTransfer() {
    if (this.mode !== 'perevodnoy' || this.phase !== 'defend' || !this.table.length) return false;
    if (!this.table.every((x) => !x.d)) return false;
    if (new Set(this.table.map((x) => rankOf(x.a))).size !== 1) return false;
    if (this.table.length >= MAX_TABLE) return false;
    const nd = this.nextActive(this.defId);
    return !!nd && nd.id !== this.defId && nd.cards.length >= this.table.length + 1;
  }

  canTransferCard(id, card) {
    if (id !== this.defId || !this.canTransfer()) return false;
    const p = this.get(id);
    return p.cards.includes(card) && rankOf(card) === rankOf(this.table[0].a);
  }

  transfer(id, card) {
    if (this.mode !== 'perevodnoy') throw new Error('У цьому режимі переводити не можна');
    if (this.phase !== 'defend' || id !== this.defId) throw new Error('Зараз не ваш хід');
    if (!this.canTransferCard(id, card)) throw new Error('Перевести цією картою не можна');
    const p = this.get(id);
    const nd = this.nextActive(this.defId);
    p.cards = p.cards.filter((c) => c !== card);
    this.table.push({ a: card, d: null });
    this.mainId = id;
    this.defId = nd.id;
    this.phase = 'defend';
    this._actor = this.defId;
    this.passes.clear();
  }

  // the player's clock ran out / he left: take when defending, otherwise the cheapest legal move
  forceAct(id) {
    if (this.finished || this._actor !== id) return;
    if (this.phase === 'defend') return this.take(id);
    if (this.table.length === 0) {
      const p = this.get(id);
      const lowest = [...p.cards].sort((x, y) => this._val(x) - this._val(y))[0];
      return this.attack(id, [lowest]);
    }
    return this.done(id);
  }

  _val(c) { return rv(c) + (suitOf(c) === this.trump ? 20 : 0); }

  // ---------- end of round / game ----------
  _endRound(defended) {
    const def = this.get(this.defId);
    const all = this.table.flatMap((x) => (x.d ? [x.a, x.d] : [x.a]));
    if (defended) this.discard.push(...all);
    else def.cards.push(...all);
    this.table = [];
    const drawers = [...this._attackers(), ...(def.out ? [] : [def])];
    for (const p of drawers) while (p.cards.length < HAND && this.deck.length) p.cards.push(this.deck.shift());
    if (!this.deck.length) {
      for (const p of drawers) {
        if (!p.out && p.cards.length === 0) { p.out = true; this.outOrder.push(p.id); p.place = this.outOrder.length; }
      }
    }
    const alive = this.players.filter((p) => !p.out);
    if (alive.length <= 1) return this._settle(alive[0] || null);
    const nextMain = defended && !def.out ? def.id : this.nextActive(def.id).id;
    this._startRound(nextMain);
  }

  _settle(fool) {
    const n = this.players.length;
    const ante = this.ante;
    const delta = new Map(this.players.map((p) => [p.id, 0]));
    if (!fool) {
      for (const p of this.players) p.stack += ante;
    } else {
      const share = Math.floor(ante / (n - 1));
      const rem = ante - share * (n - 1);
      for (const p of this.players) {
        if (p.id === fool.id) { delta.set(p.id, -ante); continue; }
        const extra = share + (p.id === this.outOrder[0] ? rem : 0);
        p.stack += ante + extra;
        delta.set(p.id, extra);
      }
    }
    this.finished = true;
    this.phase = 'done';
    this._actor = null;
    this.result = {
      type: fool ? 'durak' : 'draw', mode: this.mode, durakId: fool ? fool.id : null, seed: this.seed,
      rows: this.players.map((p) => ({ id: p.id, name: p.name, delta: delta.get(p.id), place: p.place, cards: [...p.cards] })),
    };
  }

  // ---------- view ----------
  view(playerId) {
    const me = playerId;
    const turn = this.actorId;
    let legal = null;
    if (turn && turn === me) {
      legal = {
        role: this.phase,
        canDone: this.phase !== 'defend' && this.table.length > 0,
        canTake: this.phase === 'defend',
        canTransfer: this.canTransfer(),
      };
    }
    return {
      game: 'durak', mode: this.mode, phase: this.phase, seedHash: this.seedHash, trump: this.trump,
      trumpCard: this.trumpCard, deckCount: this.deck.length, mainId: this.mainId, defId: this.defId,
      turnId: turn, pot: this.pot, ante: this.ante,
      table: this.table.map((x) => ({ a: x.a, d: x.d })),
      players: this.players.map((p) => ({
        id: p.id, name: p.name, stack: p.stack, count: p.cards.length, out: p.out, place: p.place,
        cards: p.id === me || this.finished ? [...p.cards] : null,
      })),
      legal,
      result: this.result,
    };
  }
}

// ---------- bots ----------
function botMove(h, id, rand = Math.random) {
  const p = h.get(id);
  const tr = h.trump;
  const val = (c) => rv(c) + (suitOf(c) === tr ? 20 : 0);
  const sorted = [...p.cards].sort((a, b) => val(a) - val(b));
  if (h.phase === 'defend') {
    if (h.canTransfer()) {
      const t = sorted.find((c) => suitOf(c) !== tr && h.canTransferCard(id, c));
      if (t && rand() < 0.7) return { type: 'transfer', card: t };
    }
    const und = h.table.filter((x) => !x.d);
    const target = und[0].a;
    const beaters = sorted.filter((c) => beats(c, target, tr));
    if (!beaters.length) return { type: 'take' };
    // rather take a cheap card than burn a trump early
    if (suitOf(beaters[0]) === tr && suitOf(target) !== tr && h.deck.length > 4 && rv(target) <= 3 && rand() < 0.5) {
      return { type: 'take' };
    }
    return { type: 'defend', card: beaters[0], target };
  }
  // attack / throw in
  if (h.table.length === 0) {
    const low = sorted[0];
    const def = h.get(h.defId);
    const group = suitOf(low) === tr ? [low] : p.cards.filter((c) => rankOf(c) === rankOf(low) && suitOf(c) !== tr);
    return { type: 'attack', cards: group.slice(0, Math.max(1, def.cards.length)) };
  }
  const ranks = h._tableRanks();
  const cand = sorted.filter((c) => ranks.has(rankOf(c)) && (suitOf(c) !== tr || h.deck.length === 0));
  if (!cand.length) return { type: 'done' };
  if (h.phase === 'attack' && rv(cand[0]) > 5 && h.deck.length > 0) return { type: 'done' }; // keep high cards
  if (h.phase === 'attack' && rand() < 0.25) return { type: 'done' };
  return { type: 'attack', cards: [cand[0]] };
}

module.exports = { DurakHand, botMove, beats, HAND, MAX_TABLE };
