// Texas Hold'em (no-limit, cash game): engine for one hand. Pure logic, no I/O — PokerTable drives it.
//
// Rules (agreed with the product owner):
//  - 52 cards shuffled from a committed seed (provably fair). Two hole cards each, board 3+1+1.
//  - Big blind = the table's ante, small blind = half of it. Heads-up: the button is the small blind and acts first before the flop.
//  - No-limit: a raise must be at least the size of the previous raise (or the big blind); all-in for less is always allowed.
//    An all-in that is a short raise does not give players who already acted the right to raise again.
//  - Side pots are built from every player's total contribution; an uncalled bet comes back to its owner.
//  - Odd chips of a split pot go to the winner nearest to the left of the button. No rake.
'use strict';
const { newSeed, seedHash } = require('./engine');
const { shoe } = require('./blackjack');

const RANK_VAL = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 11, Q: 12, K: 13, A: 14 };
const rankOf = (c) => RANK_VAL[c.slice(0, -1)];
const suitOf = (c) => c.slice(-1);

const CAT_LABEL = ['Старша карта', 'Пара', 'Дві пари', 'Трійка', 'Стріт', 'Флеш', 'Фул-гауз', 'Каре', 'Стріт-флеш'];

// highest card of a 5-in-a-row among a set of rank values (ace also plays low), or 0
function straightHigh(ranks) {
  const set = new Set(ranks);
  if (set.has(14)) set.add(1);
  for (let hi = 14; hi >= 5; hi--) {
    let ok = true;
    for (let k = 0; k < 5; k++) if (!set.has(hi - k)) { ok = false; break; }
    if (ok) return hi;
  }
  return 0;
}

const pack = (cat, tb) => {
  let s = cat;
  for (let i = 0; i < 5; i++) s = s * 15 + (tb[i] || 0);
  return s;
};

// best 5-card hand out of 5..7 cards → { score (higher wins), cat, label }
function evaluate(cards) {
  const ranks = cards.map(rankOf);
  const bySuit = {};
  for (const c of cards) (bySuit[suitOf(c)] ||= []).push(rankOf(c));
  const flushRanks = Object.values(bySuit).find((a) => a.length >= 5);
  if (flushRanks) {
    const sf = straightHigh(flushRanks);
    if (sf) return { score: pack(8, [sf]), cat: 8, label: sf === 14 ? 'Роял-флеш' : 'Стріт-флеш' };
  }
  const count = {};
  for (const r of ranks) count[r] = (count[r] || 0) + 1;
  const groups = Object.entries(count).map(([r, n]) => [Number(r), n]).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const desc = [...ranks].sort((a, b) => b - a);
  const quad = groups.find((g) => g[1] === 4);
  if (quad) {
    const kick = desc.find((r) => r !== quad[0]);
    return { score: pack(7, [quad[0], kick]), cat: 7, label: CAT_LABEL[7] };
  }
  const trips = groups.filter((g) => g[1] === 3);
  const pairs = groups.filter((g) => g[1] === 2);
  if (trips.length && (trips.length > 1 || pairs.length)) {
    const low = trips.length > 1 ? trips[1][0] : pairs[0][0];
    return { score: pack(6, [trips[0][0], low]), cat: 6, label: CAT_LABEL[6] };
  }
  if (flushRanks) {
    const top = [...flushRanks].sort((a, b) => b - a).slice(0, 5);
    return { score: pack(5, top), cat: 5, label: CAT_LABEL[5] };
  }
  const st = straightHigh(ranks);
  if (st) return { score: pack(4, [st]), cat: 4, label: CAT_LABEL[4] };
  if (trips.length) {
    const kick = desc.filter((r) => r !== trips[0][0]).slice(0, 2);
    return { score: pack(3, [trips[0][0], ...kick]), cat: 3, label: CAT_LABEL[3] };
  }
  if (pairs.length >= 2) {
    const kick = desc.find((r) => r !== pairs[0][0] && r !== pairs[1][0]);
    return { score: pack(2, [pairs[0][0], pairs[1][0], kick]), cat: 2, label: CAT_LABEL[2] };
  }
  if (pairs.length === 1) {
    const kick = desc.filter((r) => r !== pairs[0][0]).slice(0, 3);
    return { score: pack(1, [pairs[0][0], ...kick]), cat: 1, label: CAT_LABEL[1] };
  }
  return { score: pack(0, desc.slice(0, 5)), cat: 0, label: CAT_LABEL[0] };
}

const STREETS = ['preflop', 'flop', 'turn', 'river'];

class PokerHand {
  constructor({ seats, ante, seed = newSeed(), deck = null, button = 0 }) {
    if (seats.length < 2 || seats.length > 9) throw new Error('Покер: від 2 до 9 гравців');
    this.bb = ante;
    this.sb = Math.max(1, Math.floor(ante / 2));
    this.ante = ante;
    this.seed = seed;
    this.seedHash = seedHash(seed);
    this.deck = deck ? [...deck] : shoe(seed, 1);
    this.pos = 0;
    this.players = seats.map((s) => ({
      id: s.id, name: s.name, stack: s.stack, start: s.stack, bet: 0, total: 0, cards: [], status: 'active',
      acted: false, canRaise: true, last: '', shown: false,
    }));
    const n = this.players.length;
    this.btn = ((button % n) + n) % n;
    this.sbIdx = n === 2 ? this.btn : (this.btn + 1) % n;
    this.bbIdx = n === 2 ? (this.btn + 1) % 2 : (this.btn + 2) % n;
    this.board = [];
    this.street = 'preflop';
    this.phase = 'betting'; // betting | runout | done
    this.currentBet = 0;
    this.lastRaise = this.bb;
    this.turnIdx = -1;
    this.finished = false;
    this.result = null;

    this._post(this.players[this.sbIdx], this.sb);
    this._post(this.players[this.bbIdx], this.bb);
    this.currentBet = Math.max(this.players[this.sbIdx].bet, this.players[this.bbIdx].bet);
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < n; i++) this.players[(this.sbIdx + i) % n].cards.push(this._draw());
    }
    this.turnIdx = this.bbIdx; // the first to act is the next seat after the big blind (heads-up: the small blind)
    this._progress();
  }

  get(id) { return this.players.find((p) => p.id === id); }
  get turnId() { return this.phase === 'betting' && this.turnIdx >= 0 ? this.players[this.turnIdx].id : null; }
  get pot() { return this.players.reduce((s, p) => s + p.total, 0); }

  _draw() {
    if (this.pos >= this.deck.length) throw new Error('deck exhausted');
    return this.deck[this.pos++];
  }

  _commit(p, amount) {
    const a = Math.min(amount, p.stack);
    p.stack -= a;
    p.bet += a;
    p.total += a;
    if (p.stack === 0) p.status = 'allin';
    return a;
  }

  _post(p, amount) { this._commit(p, amount); }

  // ---------- flow ----------
  _live() { return this.players.filter((p) => p.status !== 'folded'); }
  _canAct(p) { return p.status === 'active' && (!p.acted || p.bet < this.currentBet); }

  // after any action (and after the deal): find who acts next, or close the street
  _progress() {
    const live = this._live();
    if (live.length === 1) return this._settle();
    const active = this.players.filter((p) => p.status === 'active');
    const n = this.players.length;
    let next = -1;
    for (let i = 1; i <= n; i++) {
      const idx = (this.turnIdx + i) % n;
      if (this._canAct(this.players[idx])) { next = idx; break; }
    }
    const nobodyFaces = active.length === 1 && active[0].bet >= this.currentBet;
    if (next < 0 || nobodyFaces) return this._endStreet();
    this.turnIdx = next;
    return undefined;
  }

  _endStreet() {
    for (const p of this.players) {
      p.bet = 0;
      p.acted = false;
      p.canRaise = true;
      p.last = p.status === 'folded' ? 'Фолд' : p.status === 'allin' ? 'Олл-ін' : '';
    }
    this.currentBet = 0;
    this.lastRaise = this.bb;
    if (this.street === 'river') return this._settle();
    this._dealStreet();
    const active = this.players.filter((p) => p.status === 'active');
    if (active.length >= 2) {
      this.phase = 'betting';
      this.turnIdx = this.btn; // first active seat after the button acts
      return this._progress();
    }
    // nobody (or only one) can still bet: show the cards and run the board out
    this.phase = 'runout';
    this.turnIdx = -1;
    for (const p of this._live()) p.shown = true;
    return undefined;
  }

  _dealStreet() {
    const next = STREETS[STREETS.indexOf(this.street) + 1];
    const k = next === 'flop' ? 3 : 1;
    for (let i = 0; i < k; i++) this.board.push(this._draw());
    this.street = next;
  }

  // one step of the all-in run-out; true when the hand is settled
  runoutStep() {
    if (this.phase !== 'runout') return this.finished;
    if (this.street === 'river') { this._settle(); return true; }
    this._dealStreet();
    return false;
  }

  // ---------- actions ----------
  legalFor(id) {
    const p = this.get(id);
    if (!p || this.phase !== 'betting' || this.turnId !== id) return null;
    const toCall = this.currentBet - p.bet;
    const others = this.players.some((o) => o !== p && o.status === 'active');
    const maxTo = p.bet + p.stack;
    const canRaise = p.canRaise && others && p.stack > toCall;
    return {
      canCheck: toCall <= 0,
      canCall: toCall > 0,
      callAmount: Math.min(toCall, p.stack),
      canRaise,
      minRaiseTo: Math.min(this.currentBet + this.lastRaise, maxTo),
      maxRaiseTo: maxTo,
      currentBet: this.currentBet,
      pot: this.pot,
    };
  }

  act(id, action) {
    if (this.phase !== 'betting' || id !== this.turnId) throw new Error('Зараз не ваш хід');
    const p = this.get(id);
    const toCall = this.currentBet - p.bet;
    let type = action.type;
    if (type === 'allin') type = p.bet + p.stack > this.currentBet ? 'raise' : 'call';
    if (type === 'raise' && action.type === 'allin') action = { ...action, amount: p.bet + p.stack };

    switch (type) {
      case 'fold':
        p.status = 'folded';
        p.last = 'Фолд';
        break;
      case 'check':
        if (toCall > 0) throw new Error('Не можна чекати: є ставка');
        p.acted = true;
        p.last = 'Чек';
        break;
      case 'call': {
        if (toCall <= 0) { p.acted = true; p.last = 'Чек'; break; }
        this._commit(p, toCall);
        p.acted = true;
        p.last = p.status === 'allin' ? 'Олл-ін' : 'Колл';
        break;
      }
      case 'raise': {
        const to = Number(action.amount);
        const maxTo = p.bet + p.stack;
        const legal = this.legalFor(id);
        if (!legal.canRaise) throw new Error('Рейзити зараз не можна');
        if (!Number.isInteger(to) || to > maxTo) throw new Error('Неприпустима ставка');
        if (to <= this.currentBet) throw new Error('Рейз має бути більшим за поточну ставку');
        const minTo = this.currentBet + this.lastRaise;
        if (to < minTo && to < maxTo) throw new Error(`Мінімальний рейз до ${Math.min(minTo, maxTo)}`);
        const wasBet = this.currentBet === 0;
        const inc = to - this.currentBet;
        this._commit(p, to - p.bet);
        const full = inc >= this.lastRaise;
        if (full) {
          this.lastRaise = inc;
          for (const o of this.players) if (o !== p) o.canRaise = true;
        }
        this.currentBet = to;
        p.acted = true;
        for (const o of this.players) if (o !== p) o.acted = false;
        p.last = p.status === 'allin' ? 'Олл-ін' : wasBet ? `Ставка ${to}` : `Рейз ${to}`;
        break;
      }
      default:
        throw new Error('Невідома дія');
    }
    p.canRaise = false;
    return this._progress();
  }

  // timeout / player left: check if free, otherwise fold
  forceAct(id) {
    if (this.phase !== 'betting' || id !== this.turnId) return;
    const p = this.get(id);
    this.act(id, { type: p.bet >= this.currentBet ? 'check' : 'fold' });
  }

  // ---------- settlement ----------
  _settle() {
    const live = this._live();
    const showdown = live.length > 1;
    const n = this.players.length;
    const order = (p) => (this.players.indexOf(p) - this.btn - 1 + n * 2) % n; // distance to the left of the button
    const pots = [];
    if (!showdown) {
      const w = live[0];
      const amount = this.pot;
      w.stack += amount;
      pots.push({ amount, eligible: [w.id], winners: [w.id] });
    } else {
      for (const p of live) p.ev = evaluate([...p.cards, ...this.board]);
      const levels = [...new Set(live.map((p) => p.total))].sort((a, b) => a - b);
      let prev = 0;
      levels.forEach((L, li) => {
        const last = li === levels.length - 1;
        const amount = this.players.reduce((s, p) => s + (last ? Math.max(0, p.total - prev) : Math.min(p.total, L) - Math.min(p.total, prev)), 0);
        prev = L;
        if (amount <= 0) return;
        const eligible = live.filter((p) => p.total >= L);
        const best = Math.max(...eligible.map((p) => p.ev.score));
        const winners = eligible.filter((p) => p.ev.score === best).sort((a, b) => order(a) - order(b));
        const share = Math.floor(amount / winners.length);
        let rest = amount - share * winners.length;
        for (const w of winners) { w.stack += share + (rest > 0 ? 1 : 0); if (rest > 0) rest--; }
        pots.push({ amount, eligible: eligible.map((p) => p.id), winners: winners.map((p) => p.id), label: winners[0].ev.label });
      });
    }
    const rows = this.players.map((p) => ({
      id: p.id, total: p.total, delta: p.stack - p.start, folded: p.status === 'folded',
      cards: showdown && p.status !== 'folded' ? [...p.cards] : null,
      label: showdown && p.status !== 'folded' ? p.ev.label : null,
    }));
    this.finished = true;
    this.phase = 'done';
    this.turnIdx = -1;
    for (const p of this.players) { p.bet = 0; }
    this.result = { type: 'settled', seed: this.seed, showdown, board: [...this.board], pots, rows };
    return true;
  }

  // ---------- view ----------
  view(playerId) {
    const reveal = this.finished && this.result?.showdown;
    return {
      game: 'poker', phase: this.phase, street: this.street, seedHash: this.seedHash, ante: this.ante, bb: this.bb, sb: this.sb,
      board: [...this.board], pot: this.pot, turnId: this.turnId, currentBet: this.currentBet,
      buttonId: this.players[this.btn].id, sbId: this.players[this.sbIdx].id, bbId: this.players[this.bbIdx].id,
      players: this.players.map((p) => {
        const open = p.id === playerId || p.shown || (reveal && p.status !== 'folded');
        return {
          id: p.id, stack: p.stack, bet: p.bet, total: p.total, status: p.status, last: p.last,
          cards: p.status === 'folded' && p.id !== playerId ? [] : open ? [...p.cards] : p.cards.map(() => null),
        };
      }),
      best: (() => { const me = this.get(playerId); return me && me.status !== 'folded' && this.board.length >= 3 ? evaluate([...me.cards, ...this.board]).label : null; })(),
      legal: this.legalFor(playerId),
      result: this.result,
    };
  }
}

// ---------- bots ----------
// preflop strength 0..1 (Chen-style)
function preflopStrength(cards) {
  const [a, b] = cards.map(rankOf).sort((x, y) => y - x);
  const val = (r) => (r === 14 ? 10 : r === 13 ? 8 : r === 12 ? 7 : r === 11 ? 6 : r / 2);
  let s = val(a);
  if (a === b) s = Math.max(5, s * 2);
  else {
    if (suitOf(cards[0]) === suitOf(cards[1])) s += 2;
    const gap = a - b - 1;
    s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
    if (gap <= 1 && a < 12) s += 1;
  }
  return Math.max(0, Math.min(1, (s + 1) / 21));
}

function postflopStrength(cards, board) {
  const ev = evaluate([...cards, ...board]);
  let s;
  if (ev.cat >= 4) s = 0.9 + Math.min(0.09, (ev.cat - 4) * 0.02);
  else if (ev.cat === 3) s = 0.8;
  else if (ev.cat === 2) s = 0.72;
  else if (ev.cat === 1) {
    const hole = cards.map(rankOf);
    const boardMax = Math.max(...board.map(rankOf));
    const pairRank = Number(Object.entries(board.concat(cards).map(rankOf).reduce((m, r) => { m[r] = (m[r] || 0) + 1; return m; }, {})).find(([, n]) => n >= 2)?.[0]);
    s = hole.includes(pairRank) ? (pairRank >= boardMax ? 0.56 : 0.44) : 0.3;
  } else s = 0.12 + Math.max(...cards.map(rankOf)) / 120;
  if (board.length < 5 && ev.cat < 4) {
    const suits = {};
    for (const c of [...cards, ...board]) suits[suitOf(c)] = (suits[suitOf(c)] || 0) + 1;
    if (cards.some((c) => suits[suitOf(c)] >= 4)) s += 0.2;
    const set = new Set([...cards, ...board].map(rankOf));
    if (set.has(14)) set.add(1);
    for (let lo = 1; lo <= 10; lo++) {
      let k = 0;
      for (let r = lo; r < lo + 5; r++) if (set.has(r)) k++;
      if (k === 4) { s += 0.12; break; }
    }
  }
  return Math.min(1, s);
}

function botMove(h, id, rand = Math.random) {
  const p = h.get(id);
  const lg = h.legalFor(id);
  const toCall = lg.callAmount;
  const pot = h.pot;
  const s = h.board.length ? postflopStrength(p.cards, h.board) : preflopStrength(p.cards);
  const r = rand();
  const odds = toCall / (pot + toCall || 1);
  const sizeTo = (frac) => {
    const raw = Math.round((h.currentBet + frac * (pot + toCall)) / h.sb) * h.sb;
    const to = Math.max(lg.minRaiseTo, Math.min(lg.maxRaiseTo, raw));
    return to >= p.bet + p.stack * 0.7 ? { type: 'allin' } : { type: 'raise', amount: to };
  };
  const call = toCall > 0 ? { type: 'call' } : { type: 'check' };
  if (toCall === 0) {
    if (lg.canRaise && ((s > 0.62 && r < 0.75) || (s > 0.4 && r < 0.28) || r < 0.06)) {
      if (h.board.length) return sizeTo(s > 0.8 ? 0.75 : 0.5);
      const open = Math.round((h.bb * (2.5 + rand())) / h.sb) * h.sb;
      const to = Math.max(lg.minRaiseTo, Math.min(lg.maxRaiseTo, open));
      return to >= p.bet + p.stack ? { type: 'allin' } : { type: 'raise', amount: to };
    }
    return { type: 'check' };
  }
  if (lg.canRaise && s > 0.85 && r < 0.65) return sizeTo(1);
  if (lg.canRaise && s > 0.68 && r < 0.25) return sizeTo(0.7);
  if (s > odds + 0.15) return call;
  if (s > odds && r < 0.55) return call;
  if (toCall <= h.bb && r < 0.3) return call; // cheap look
  return { type: 'fold' };
}

module.exports = { PokerHand, evaluate, botMove, preflopStrength, postflopStrength, CAT_LABEL };
