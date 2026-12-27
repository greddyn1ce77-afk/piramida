// Solo games against the house: Plinko, «Ракета» (crash), «Вгору/Вниз» (leveraged price) and the
// table-style games of pit.js (Mines, Dice, Hi-Lo, Рулетка, Keno, Колесо, Tower).
// Every round is provably fair: before the bet the server shows sha256(seed) of the NEXT round,
// the round is played out of that seed, and the seed is revealed with the result.
// Rounds of «Ракета» and «Вгору/Вниз» keep running on server timers, so a dropped connection
// can't dodge a loss: the bet is taken when the round starts and the payout is credited when it ends.
'use strict';
const crypto = require('crypto');
const { newSeed, seedHash } = require('./engine');
const plinko = require('./plinko');
const crash = require('./crash');
const { RocketRoom } = require('./rocket');
const trade = require('./trade');
const pit = require('./pit');

const BET_MIN = 10;
const BET_MAX = 5000;
const PLINKO_GAP_MS = 120;
const RECENT_KEEP = 30;
const IDLE_MS = 3 * 60 * 1000;   // an abandoned ladder game is cashed out by itself
const GAMES = {
  plinko: 'Plinko', crash: 'Ракета', trade: 'Вгору/Вниз',
  mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo', roulette: 'Рулетка', keno: 'Keno', wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти',
};
const PIT_GAMES = ['mines', 'dice', 'hilo', 'roulette', 'keno', 'wheel', 'tower', 'baccarat', 'slots'];
const LADDERS = ['mines', 'hilo', 'tower'];

// Payouts are whole chips. Rounding the fraction up with probability = fraction (random draw
// from the committed seed) keeps the expected payout exactly equal to the unrounded amount,
// unlike floor (house-biased) or round (exploitable by picking the lucky fractions).
function settle(amount, seed) {
  const whole = Math.floor(amount + 1e-9);
  const frac = amount - whole;
  if (frac < 1e-9) return whole;
  const h = crypto.createHmac('sha256', seed).update('round').digest();
  const r = (h.readUInt32BE(0) * 2 ** 21 + (h.readUInt32BE(4) >>> 11)) / 2 ** 53;
  return whole + (frac > r ? 1 : 0);
}

const round2 = (x) => Math.round(x * 100) / 100;

class SoloHub {
  constructor({ wallet, emit, now = () => Date.now(), betMin = BET_MIN, betMax = BET_MAX }) {
    this.betMin = betMin;     // the ⭐ hub has its own, lower limits
    this.betMax = betMax;
    this.wallet = wallet;
    this.emit = emit;       // (userId, message) => false when the player is offline
    this.now = now;
    this.users = new Map();
    this.rocket = new RocketRoom({ wallet, emit, settle, now, betMin, betMax });
  }

  _u(id) {
    let u = this.users.get(id);
    if (!u) {
      u = { seeds: {}, crash: null, trade: null, mines: null, hilo: null, tower: null, lastPlinko: 0,
        recent: Object.fromEntries(Object.keys(GAMES).map((g) => [g, []])) };
      for (const g of Object.keys(GAMES)) this._commit(u, g);
      this.users.set(id, u);
    }
    return u;
  }

  _commit(u, game) {
    const seed = newSeed();
    u.seeds[game] = { seed, hash: seedHash(seed) };
  }

  _take(id, bet) {
    bet = Number(bet);
    if (!Number.isInteger(bet) || bet < this.betMin || bet > this.betMax) throw new Error(`Ставка: від ${this.betMin} до ${this.betMax}`);
    if (this.wallet.balance(id) < bet) throw new Error('Недостатньо фішок');
    this.wallet.guard?.(id);   // daily limits / pause
    this.wallet.take(id, bet, 'solo_bet');
    return bet;
  }

  _record(id, game, bet, payout, combo) {
    if (typeof this.wallet.recordHand !== 'function') return;
    this.wallet.recordHand(id, { ts: this.now(), game, table: GAMES[game], private: false,
      ante: bet, delta: payout - bet, won: payout > bet, folded: false, combo });
  }

  _push(u, game, item) {
    u.recent[game].unshift(item);
    if (u.recent[game].length > RECENT_KEEP) u.recent[game].length = RECENT_KEEP;
  }

  // everything the client needs after (re)connecting
  snapshot(id) {
    const u = this._u(id);
    return {
      t: 'solo', ev: 'state', bounds: { min: this.betMin, max: this.betMax },
      commits: Object.fromEntries(Object.keys(GAMES).map((g) => [g, u.seeds[g].hash])),
      recent: u.recent,
      plinkoTables: plinko.TABLES,
      pit: this._pitConfig(),
      ladders: { mines: u.mines && this._ladderView('mines', u.mines), hilo: u.hilo && this._ladderView('hilo', u.hilo),
        tower: u.tower && this._ladderView('tower', u.tower) },
      crash: u.crash && this._crashView(u.crash),
      trade: u.trade && this._tradeView(u.trade),
      balance: this.wallet.balance(id),
    };
  }

  // ---------- Plinko ----------
  plinko(id, { bet, risk, rows }) {
    const u = this._u(id);
    rows = Number(rows);
    const tbl = plinko.table(risk, rows);
    if (!tbl) throw new Error('Невірні параметри Plinko');
    const t = this.now();
    if (t - u.lastPlinko < PLINKO_GAP_MS) throw new Error('Занадто швидко');
    bet = this._take(id, bet);
    u.lastPlinko = t;
    const { seed, hash } = u.seeds.plinko;
    this._commit(u, 'plinko');
    const { path, bin } = plinko.drop(seed, rows);
    const mult = tbl[bin];
    const payout = settle(bet * mult, seed);
    if (payout > 0) this.wallet.give(id, payout, 'solo_win');
    this._record(id, 'plinko', bet, payout, `×${mult}`);
    this._push(u, 'plinko', { mult, bin });
    const msg = { t: 'solo', ev: 'plinko', bet, risk, rows, path, bin, mult, payout, seed, hash,
      nextHash: u.seeds.plinko.hash, balance: this.wallet.balance(id) };
    this.emit(id, msg);
    return msg;
  }

  // ---------- Спільна ракета ----------
  rocketOp(id, name, msg) {
    switch (msg.op) {
      case 'join': case 'state': return this.rocket.join(id, name);
      case 'leave': return this.rocket.leave(id);
      case 'bet': return this.rocket.bet(id, name, { bet: msg.bet, auto: msg.auto });
      case 'cashout': return this.rocket.cashout(id);
      default: throw new Error('unknown message');
    }
  }

  // ---------- Ракета ----------
  _crashView(r) {
    return { bet: r.bet, auto: r.auto, hash: r.hash, elapsed: this.now() - r.startTs };
  }

  crashStart(id, { bet, auto }) {
    const u = this._u(id);
    if (u.crash) throw new Error('Раунд уже триває');
    if (auto != null && auto !== '') {
      auto = round2(Number(auto));
      if (!(auto >= crash.MIN_CASHOUT && auto <= crash.MAX_CRASH)) throw new Error(`Авто-вивід: від ${crash.MIN_CASHOUT} до ${crash.MAX_CRASH}`);
    } else auto = null;
    bet = this._take(id, bet);
    const { seed, hash } = u.seeds.crash;
    this._commit(u, 'crash');
    const c = crash.crashPoint(seed);
    const r = { seed, hash, bet, auto, c, startTs: this.now(), timer: null };
    u.crash = r;
    // when the round ends by itself: auto-cashout if it is reachable, otherwise the crash
    if (auto && auto <= c) r.timer = setTimeout(() => this._crashEnd(id, auto), crash.timeFor(auto));
    else r.timer = setTimeout(() => this._crashEnd(id, null), crash.timeFor(round2(c + 0.01)));
    r.timer.unref?.();
    this.emit(id, { t: 'solo', ev: 'crashStart', ...this._crashView(r), balance: this.wallet.balance(id), nextHash: u.seeds.crash.hash });
  }

  crashCashout(id) {
    const u = this._u(id);
    const r = u.crash;
    if (!r) throw new Error('Немає активного раунду');
    const x = crash.multiplierAt(this.now() - r.startTs);
    if (x < crash.MIN_CASHOUT) throw new Error('Ще рано забирати');
    this._crashEnd(id, x <= r.c ? x : null);
  }

  // cashed = multiplier the player got out at, or null when the rocket crashed first
  _crashEnd(id, cashed) {
    const u = this._u(id);
    const r = u.crash;
    if (!r) return;
    clearTimeout(r.timer);
    u.crash = null;
    const payout = cashed ? settle(r.bet * cashed, r.seed) : 0;
    if (payout > 0) this.wallet.give(id, payout, 'solo_win');
    this._record(id, 'crash', r.bet, payout, cashed ? `×${cashed.toFixed(2)}` : `💥 ${r.c.toFixed(2)}`);
    this._push(u, 'crash', { c: r.c, win: !!cashed });
    const sent = this.emit(id, { t: 'solo', ev: 'crashEnd', crash: r.c, cashed, bet: r.bet, payout, seed: r.seed, hash: r.hash,
      nextHash: u.seeds.crash.hash, balance: this.wallet.balance(id) });
    if (sent === false) this.release(id);
  }

  // ---------- Вгору/Вниз ----------
  _tradeView(r) {
    const k = r.k;
    return { bet: r.bet, dir: r.dir, lev: r.lev, tp: r.tp, hash: r.hash, p0: r.p0, hist: r.hist, liq: r.liq,
      ks: r.ks, k, price: trade.priceAt(r.p0, k), value: Math.floor(trade.value(r.bet, r.dir, r.lev, k)), tickMs: trade.TICK_MS,
      maxTicks: trade.MAX_TICKS, capital: round2(trade.RTP * r.bet) };
  }

  tradeStart(id, { bet, dir, lev, tp }) {
    const u = this._u(id);
    if (u.trade) throw new Error('Позиція вже відкрита');
    dir = Number(dir) > 0 ? 1 : Number(dir) < 0 ? -1 : 0;
    if (!dir) throw new Error('Оберіть Вгору або Вниз');
    lev = Number(lev);
    if (!trade.LEVERAGES.includes(lev)) throw new Error('Невірне плече');
    if (tp != null && tp !== '') {
      tp = round2(Number(tp));
      if (!(tp >= trade.MIN_TP && tp <= trade.MAX_TP)) throw new Error(`Авто-вихід: від ×${trade.MIN_TP} до ×${trade.MAX_TP}`);
    } else tp = null;
    bet = this._take(id, bet);
    const { seed, hash } = u.seeds.trade;
    this._commit(u, 'trade');
    const w = trade.walks(seed);
    const p0 = trade.entryPrice(seed);
    const r = { seed, hash, bet, dir, lev, tp, p0, future: w.future, hist: trade.history(p0, w.past), liq: trade.liqPrice(p0, dir, lev),
      k: 0, ks: [], timer: null };
    u.trade = r;
    r.timer = setInterval(() => this._tradeTick(id), trade.TICK_MS);
    r.timer.unref?.();
    this.emit(id, { t: 'solo', ev: 'tradeStart', ...this._tradeView(r), balance: this.wallet.balance(id), nextHash: u.seeds.trade.hash });
  }

  _tradeTick(id) {
    const u = this._u(id);
    const r = u.trade;
    if (!r) return;
    r.k += r.future[r.ks.length];
    r.ks.push(r.k);
    const raw = trade.value(r.bet, r.dir, r.lev, r.k);
    if (raw <= 0) return this._tradeEnd(id, 'liquidated');
    if (r.tp && raw >= r.tp * r.bet) return this._tradeEnd(id, 'tp');
    if (r.ks.length >= trade.MAX_TICKS) return this._tradeEnd(id, 'time');
    this.emit(id, { t: 'solo', ev: 'tick', k: r.k, price: trade.priceAt(r.p0, r.k), value: Math.floor(raw) });
  }

  tradeClose(id) {
    if (!this._u(id).trade) throw new Error('Немає відкритої позиції');
    this._tradeEnd(id, 'manual');
  }

  _tradeEnd(id, reason) {
    const u = this._u(id);
    const r = u.trade;
    if (!r) return;
    clearInterval(r.timer);
    u.trade = null;
    const raw = trade.value(r.bet, r.dir, r.lev, r.k);
    const payout = reason === 'liquidated' ? 0 : settle(raw, r.seed);
    if (payout > 0) this.wallet.give(id, payout, 'solo_win');
    this._record(id, 'trade', r.bet, payout, `${r.dir > 0 ? '▲' : '▼'} ×${r.lev}${reason === 'liquidated' ? ' · ліквідація' : ''}`);
    this._push(u, 'trade', { dir: r.dir, lev: r.lev, delta: payout - r.bet });
    const sent = this.emit(id, { t: 'solo', ev: 'tradeEnd', reason, k: r.k, price: trade.priceAt(r.p0, r.k), bet: r.bet, payout, seed: r.seed, hash: r.hash,
      nextHash: u.seeds.trade.hash, balance: this.wallet.balance(id) });
    if (sent === false) this.release(id);
  }


  // =====================================================================
  // Table-style games (see pit.js)
  // =====================================================================
  _pitConfig() {
    return {
      dice: { minChance: pit.DICE.MIN_N / 100, maxChance: pit.DICE.MAX_N / 100 },
      mines: { cells: pit.MINES.CELLS, min: pit.MINES.MIN, max: pit.MINES.MAX },
      tower: { rows: pit.TOWER.ROWS, diffs: pit.TOWER.DIFFS },
      keno: { n: pit.KENO.N, draw: pit.KENO.DRAW, max: pit.KENO.MAX_PICKS, tables: pit.KENO_TABLES },
      wheel: { layouts: pit.WHEEL_LAYOUTS },
      hilo: { ranks: pit.RANKS, suits: pit.SUITS },
      baccarat: { mult: pit.BACCARAT.MULT },
      slots: { symbols: pit.SLOTS.SYMBOLS, pays: pit.SLOT_PAYS, lines: pit.SLOTS.LINES },
    };
  }

  // one entry point for all table-style games: msg = { game, op, ... }
  pit(id, msg) {
    const g = msg.game;
    switch (`${g}.${msg.op}`) {
      case 'dice.bet': return this.diceBet(id, msg);
      case 'roulette.bet': return this.rouletteBet(id, msg);
      case 'keno.bet': return this.kenoBet(id, msg);
      case 'wheel.bet': return this.wheelBet(id, msg);
      case 'baccarat.bet': return this.baccaratBet(id, msg);
      case 'slots.bet': return this.slotsBet(id, msg);
      case 'mines.start': case 'hilo.start': case 'tower.start': return this.ladderStart(id, g, msg);
      case 'mines.pick': case 'tower.pick': return this.ladderPick(id, g, msg);
      case 'hilo.guess': return this.hiloGuess(id, msg);
      case 'hilo.skip': return this.hiloSkip(id);
      case 'mines.cashout': case 'hilo.cashout': case 'tower.cashout': return this.ladderEnd(id, g, 'cashout');
      default: throw new Error('unknown message');
    }
  }

  // instant games share the fast-click guard of Plinko
  _gap(u) {
    const t = this.now();
    if (t - u.lastPlinko < PLINKO_GAP_MS) throw new Error('Занадто швидко');
    u.lastPlinko = t;
  }

  // takes the bet, burns the committed seed and returns { seed, hash, nextHash }
  _round(id, u, game, bet) {
    bet = this._take(id, bet);
    const { seed, hash } = u.seeds[game];
    this._commit(u, game);
    return { bet, seed, hash, nextHash: u.seeds[game].hash };
  }

  _finish(id, u, game, r, payout, combo, recentItem, extra) {
    if (payout > 0) this.wallet.give(id, payout, 'solo_win');
    this._record(id, game, r.bet, payout, combo);
    this._push(u, game, recentItem);
    const msg = { t: 'solo', ev: 'pit', game, kind: 'result', bet: r.bet, payout, seed: r.seed, hash: r.hash,
      nextHash: r.nextHash, balance: this.wallet.balance(id), ...extra };
    this.emit(id, msg);
    return msg;
  }

  diceBet(id, { bet, chance, over }) {
    const u = this._u(id);
    const n = pit.diceN(chance);
    if (n == null) throw new Error(`Шанс: від ${pit.DICE.MIN_N / 100}% до ${pit.DICE.MAX_N / 100}%`);
    over = !!over;
    this._gap(u);
    const r = this._round(id, u, 'dice', bet);
    const roll = pit.diceRoll(r.seed);
    const win = pit.diceWins(roll, over, n);
    const mult = pit.diceMult(n);
    const payout = win ? settle(r.bet * mult, r.seed) : 0;
    return this._finish(id, u, 'dice', r, payout, `${over ? '>' : '<'} ${over ? (100 - n / 100).toFixed(2) : (n / 100).toFixed(2)} · ${(roll / 100).toFixed(2)}`,
      { win, roll, mult: round2(mult) }, { chance: n / 100, over, roll, win, mult });
  }

  rouletteBet(id, { bets }) {
    const u = this._u(id);
    const v = pit.rouletteBets(bets, this.betMin, this.betMax);
    this._gap(u);
    const r = this._round(id, u, 'roulette', v.total);
    const n = pit.rouletteSpin(r.seed);
    const payout = pit.roulettePayout(v.bets, n);
    return this._finish(id, u, 'roulette', r, payout, `${n}`, { n }, { n, bets: v.bets });
  }

  kenoBet(id, { bet, picks }) {
    const u = this._u(id);
    const p = pit.kenoPicks(picks);
    if (!p) throw new Error(`Оберіть від 1 до ${pit.KENO.MAX_PICKS} чисел`);
    this._gap(u);
    const r = this._round(id, u, 'keno', bet);
    const drawn = pit.kenoDraw(r.seed);
    const hits = p.filter((x) => drawn.includes(x));
    const mult = pit.KENO_TABLES[p.length][hits.length];
    const payout = mult ? settle(r.bet * mult, r.seed) : 0;
    return this._finish(id, u, 'keno', r, payout, `${hits.length}/${p.length}${mult ? ` ×${mult}` : ''}`,
      { k: p.length, hits: hits.length, mult }, { picks: p, drawn, hits, mult });
  }

  wheelBet(id, { bet, risk }) {
    const u = this._u(id);
    const layout = pit.WHEEL_LAYOUTS[risk];
    if (!layout) throw new Error('Невірний ризик');
    this._gap(u);
    const r = this._round(id, u, 'wheel', bet);
    const seg = pit.wheelSpin(r.seed);
    const mult = layout[seg];
    const payout = mult ? settle(r.bet * mult, r.seed) : 0;
    return this._finish(id, u, 'wheel', r, payout, `×${mult}`, { mult }, { risk, seg, mult });
  }


  baccaratBet(id, { bet, side }) {
    const u = this._u(id);
    if (!pit.BACCARAT.MULT[side]) throw new Error('Оберіть Гравця, Банкіра або Нічию');
    this._gap(u);
    const r = this._round(id, u, 'baccarat', bet);
    const h = pit.baccaratDeal(r.seed);
    const mult = pit.baccaratMult(side, h.outcome);
    const payout = mult === 1 ? r.bet : mult ? settle(r.bet * mult, r.seed) : 0;
    const names = { player: 'Гравець', banker: 'Банкір', tie: 'Нічия' };
    return this._finish(id, u, 'baccarat', r, payout, `${names[side]} ${h.pTotal}:${h.bTotal} · ${names[h.outcome]}${mult === 1 ? ' · повернено' : ''}`,
      { outcome: h.outcome, side, win: mult > 1 }, { side, player: h.player, banker: h.banker, pTotal: h.pTotal, bTotal: h.bTotal, outcome: h.outcome, mult });
  }

  slotsBet(id, { bet }) {
    const u = this._u(id);
    this._gap(u);
    const r = this._round(id, u, 'slots', bet);
    const grid = pit.slotsSpin(r.seed);
    const { wins, mult } = pit.slotsEval(grid);
    const payout = mult ? settle(r.bet * mult, r.seed) : 0;
    return this._finish(id, u, 'slots', r, payout, mult ? `×${round2(mult)} · ${wins.length} лін.` : 'без виграшу',
      { mult: round2(mult) }, { grid, wins, mult });
  }

  // ---------- ladders: Mines, Hi-Lo, Tower ----------
  _ladderMult(g, s) {
    if (g === 'mines') return pit.minesMult(s.count, s.k);
    if (g === 'tower') return pit.towerMult(s.diff, s.k);
    return s.k ? pit.RTP / s.surv : 1;
  }

  _ladderNext(g, s) {
    if (g === 'mines') return pit.minesMult(s.count, s.k + 1);
    if (g === 'tower') return pit.towerMult(s.diff, s.k + 1);
    return null;
  }

  _ladderView(g, s) {
    const v = { bet: s.bet, hash: s.hash, k: s.k, mult: round2(this._ladderMult(g, s)) };
    if (g === 'mines') { v.count = s.count; v.picked = s.picked; v.next = round2(this._ladderNext(g, s)); }
    if (g === 'tower') { v.diff = s.diff; v.picks = s.picks; v.next = round2(this._ladderNext(g, s)); }
    if (g === 'hilo') { v.trail = s.cards.slice(0, s.idx + 1); v.steps = s.steps; v.skips = s.skips; v.chances = this._hiloChances(s); }
    return v;
  }

  _hiloChances(s) {
    const rank = s.cards[s.idx].rank;
    return { hi: pit.hiloChance(rank, 'hi'), lo: pit.hiloChance(rank, 'lo'), eq: pit.hiloChance(rank, 'eq') };
  }

  _ladderTouch(id, g, s) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => this.ladderEnd(id, g, 'idle'), IDLE_MS);
    s.timer.unref?.();
  }

  ladderStart(id, g, msg) {
    const u = this._u(id);
    if (u[g]) throw new Error('Раунд уже триває');
    let s;
    if (g === 'mines') {
      const count = Number(msg.count);
      if (!Number.isInteger(count) || count < pit.MINES.MIN || count > pit.MINES.MAX) throw new Error('Невірна кількість мін');
      s = { count, picked: [] };
    } else if (g === 'tower') {
      if (!pit.TOWER.DIFFS[msg.diff]) throw new Error('Невірна складність');
      s = { diff: msg.diff, picks: [] };
    } else s = { idx: 0, surv: 1, steps: 0, skips: 0 };
    const r = this._round(id, u, g, msg.bet);
    Object.assign(s, { seed: r.seed, hash: r.hash, bet: r.bet, k: 0, timer: null });
    if (g === 'mines') s.layout = pit.minesLayout(s.seed, s.count);
    else if (g === 'tower') s.layout = pit.towerLayout(s.seed, s.diff);
    else s.cards = pit.hiloCards(s.seed);
    u[g] = s;
    this._ladderTouch(id, g, s);
    this.emit(id, { t: 'solo', ev: 'pit', game: g, kind: 'start', ...this._ladderView(g, s), nextHash: r.nextHash, balance: this.wallet.balance(id) });
  }

  ladderPick(id, g, msg) {
    const u = this._u(id);
    const s = u[g];
    if (!s) throw new Error('Немає активного раунду');
    const cell = Number(msg.cell);
    let hit;
    if (g === 'mines') {
      if (!Number.isInteger(cell) || cell < 0 || cell >= pit.MINES.CELLS || s.picked.includes(cell)) throw new Error('Невірна клітинка');
      hit = s.layout.includes(cell);
      if (!hit) s.picked.push(cell);
    } else {
      const w = pit.TOWER.DIFFS[s.diff].w;
      if (!Number.isInteger(cell) || cell < 0 || cell >= w) throw new Error('Невірна плитка');
      hit = s.layout[s.k].includes(cell);
      if (!hit) s.picks.push(cell);
    }
    if (hit) return this.ladderEnd(id, g, 'bust', cell);
    s.k++;
    const mult = this._ladderMult(g, s);
    const full = g === 'mines' ? s.k >= pit.MINES.CELLS - s.count : s.k >= pit.TOWER.ROWS;
    if (full || mult >= pit.MAX_MULT) return this.ladderEnd(id, g, 'max');
    this._ladderTouch(id, g, s);
    this.emit(id, { t: 'solo', ev: 'pit', game: g, kind: 'step', cell, k: s.k, mult: round2(mult), next: round2(this._ladderNext(g, s)) });
  }

  hiloGuess(id, { dir }) {
    const u = this._u(id);
    const s = u.hilo;
    if (!s) throw new Error('Немає активного раунду');
    if (!['hi', 'lo', 'eq'].includes(dir)) throw new Error('Невірний вибір');
    const cur = s.cards[s.idx];
    const p = pit.hiloChance(cur.rank, dir);
    if (!(p > 0)) throw new Error('Цей варіант неможливий');
    const next = s.cards[s.idx + 1];
    s.steps++;
    if (!pit.hiloWins(cur.rank, next.rank, dir)) { s.idx++; return this.ladderEnd(id, 'hilo', 'bust', dir); }
    s.idx++; s.k++; s.surv *= p;
    const mult = this._ladderMult('hilo', s);
    if (mult >= pit.MAX_MULT) return this.ladderEnd(id, 'hilo', 'max');
    this._ladderTouch(id, 'hilo', s);
    this.emit(id, { t: 'solo', ev: 'pit', game: 'hilo', kind: 'step', dir, card: next, k: s.k, mult: round2(mult), chances: this._hiloChances(s) });
  }

  hiloSkip(id) {
    const s = this._u(id).hilo;
    if (!s) throw new Error('Немає активного раунду');
    if (s.skips >= pit.HILO.MAX_SKIPS) throw new Error('Пропусків більше немає');
    s.skips++; s.idx++;
    this._ladderTouch(id, 'hilo', s);
    this.emit(id, { t: 'solo', ev: 'pit', game: 'hilo', kind: 'skip', card: s.cards[s.idx], skips: s.skips, chances: this._hiloChances(s) });
  }

  // reason: 'cashout' | 'idle' | 'max' (auto) → paid; 'bust' → lost
  ladderEnd(id, g, reason, detail) {
    const u = this._u(id);
    const s = u[g];
    if (!s) throw new Error('Немає активного раунду');
    clearTimeout(s.timer);
    u[g] = null;
    const lost = reason === 'bust';
    const mult = lost ? 0 : this._ladderMult(g, s);
    const payout = lost ? 0 : s.k === 0 ? s.bet : settle(s.bet * mult, s.seed);
    if (payout > 0) this.wallet.give(id, payout, 'solo_win');
    const combo = g === 'mines' ? `${s.count} 💣 · ${s.k} ✓` : g === 'tower' ? `${pit.TOWER.DIFFS[s.diff].name} · ${s.k}/${pit.TOWER.ROWS}`
      : `${s.k} ✓`;
    this._record(id, g, s.bet, payout, `${combo}${lost ? ' · програш' : s.k ? ` ×${mult.toFixed(2)}` : ' · повернено'}`);
    this._push(u, g, { k: s.k, win: !lost && s.k > 0, mult: round2(mult) });
    const msg = { t: 'solo', ev: 'pit', game: g, kind: 'end', reason, bust: lost, k: s.k, mult: round2(mult), bet: s.bet, payout,
      seed: s.seed, hash: s.hash, nextHash: u.seeds[g].hash, balance: this.wallet.balance(id) };
    if (g === 'mines') { msg.mines = s.layout; msg.picked = s.picked; msg.cell = detail; }
    if (g === 'tower') { msg.layout = s.layout; msg.picks = s.picks; msg.cell = detail; msg.diff = s.diff; }
    if (g === 'hilo') { msg.card = s.cards[s.idx]; msg.dir = detail; }
    const sent = this.emit(id, msg);
    if (sent === false) this.release(id);
    return msg;
  }

  // drop per-user state when nobody is playing (called when the client leaves for good)
  // an unfinished round that settles later (ladder, trade, crash, a rocket bet): the player must not switch currency now
  busy(id) {
    const u = this.users.get(id);
    return !!((u && (u.crash || u.trade || u.mines || u.hilo || u.tower)) || this.rocket._mine(id));
  }

  release(id) {
    this.rocket.leave(id);
    const u = this.users.get(id);
    if (u && !u.crash && !u.trade && !u.mines && !u.hilo && !u.tower) this.users.delete(id);
  }

  destroy() {
    this.rocket.destroy();
    for (const u of this.users.values()) {
      if (u.crash) clearTimeout(u.crash.timer);
      if (u.trade) clearInterval(u.trade.timer);
      for (const g of LADDERS) if (u[g]) clearTimeout(u[g].timer);
    }
    this.users.clear();
  }
}

module.exports = { SoloHub, settle, BET_MIN, BET_MAX, GAMES, PIT_GAMES, IDLE_MS };
