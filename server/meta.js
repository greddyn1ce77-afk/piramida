// Meta layer around the games: tasks (quests), the free daily case, the referral programme and the LIVE wins feed.
// Everything is paid in play-money chips by "the house". It listens to wallet.recordHand, so every game counts.
'use strict';
const { newSeed, seedHash, seededRandInt } = require('./engine');

const DAY = 24 * 60 * 60 * 1000;
const TZ = 'Europe/Kyiv';
const BIG_WIN = 1000;               // a "big win" for tasks
const LIVE_MIN = 500;               // wins from this size go into the LIVE strip
const LIVE_KEEP = 20;
const REF_BONUS = 1000;             // when a friend finishes his first hand
const REF_L1 = 0.01;                // share of the friend's wagers
const REF_L2 = 0.005;               // share of a friend-of-friend's wagers
const REF_MIN_CLAIM = 500;

// the case: [amount, weight out of 10000]
const CASE_ITEMS = [
  [50, 2600], [75, 2000], [100, 1600], [150, 1200], [200, 900], [300, 600],
  [400, 450], [600, 300], [1000, 180], [2000, 100], [3000, 50], [5000, 20],
];

// goal is checked against a counter; `src` says which one
const GAME_GROUPS = {
  slots: ['slots'], rocket: ['crash', 'rocket'], trade: ['trade'], poker: ['poker'], bura: ['bura'], durak: ['durak'], bj: ['blackjack'],
};
const QUESTS = [
  // daily
  { id: 'd_warm', cat: 'daily', title: 'Розминка', desc: 'Зіграйте 5 роздач', goal: 5, reward: 30, src: 'day.plays' },
  { id: 'd_win', cat: 'daily', title: 'Переможець дня', desc: 'Виграйте 3 рази', goal: 3, reward: 60, src: 'day.wins' },
  { id: 'd_streak', cat: 'daily', title: 'Три поспіль', desc: 'Виграйте 3 рази підряд', goal: 3, reward: 80, src: 'day.best' },
  { id: 'd_mix', cat: 'daily', title: 'Різноманіття', desc: 'Зіграйте у 3 різні ігри', goal: 3, reward: 70, src: 'day.mix' },
  { id: 'd_case', cat: 'daily', title: 'Кейсовий день', desc: 'Відкрийте безкоштовний кейс', goal: 1, reward: 50, src: 'day.cases' },
  { id: 'd_marathon', cat: 'daily', title: 'Марафонець дня', desc: 'Зіграйте 30 роздач', goal: 30, reward: 150, src: 'day.plays' },
  // weekly
  { id: 'w_streak', cat: 'weekly', title: 'Серія з 5 перемог', desc: 'Виграйте 5 разів підряд', goal: 5, reward: 100, src: 'week.best' },
  { id: 'w_days', cat: 'weekly', title: 'Не зникай', desc: 'Грайте у 5 різних днів', goal: 5, reward: 200, src: 'week.days' },
  { id: 'w_big', cat: 'weekly', title: 'Великий куш', desc: `Один виграш від ${BIG_WIN}`, goal: 1, reward: 200, src: 'week.big' },
  { id: 'w_regular', cat: 'weekly', title: 'Завсідник', desc: 'Зіграйте 150 роздач', goal: 150, reward: 300, src: 'week.plays' },
  { id: 'w_master', cat: 'weekly', title: 'Майстер тижня', desc: 'Виграйте 50 разів', goal: 50, reward: 500, src: 'week.wins' },
  // per game (weekly)
  { id: 'g_slots', cat: 'game', title: 'Слоти', desc: 'Зробіть 20 спінів', goal: 20, reward: 100, src: 'week.g.slots', game: 'slots' },
  { id: 'g_rocket', cat: 'game', title: 'Ракета', desc: 'Зіграйте 15 польотів', goal: 15, reward: 100, src: 'week.g.rocket', game: 'rocket' },
  { id: 'g_trade', cat: 'game', title: 'Вгору/Вниз', desc: 'Закрийте 10 угод', goal: 10, reward: 100, src: 'week.g.trade', game: 'trade' },
  { id: 'g_poker', cat: 'game', title: 'Покер', desc: 'Зіграйте 10 роздач', goal: 10, reward: 120, src: 'week.g.poker', game: 'poker' },
  { id: 'g_bura', cat: 'game', title: 'Бура', desc: 'Зіграйте 10 партій', goal: 10, reward: 100, src: 'week.g.bura', game: 'bura' },
  { id: 'g_durak', cat: 'game', title: 'Дурак', desc: 'Зіграйте 8 партій', goal: 8, reward: 100, src: 'week.g.durak', game: 'durak' },
  { id: 'g_bj', cat: 'game', title: 'Блекджек', desc: 'Зіграйте 15 роздач', goal: 15, reward: 100, src: 'week.g.bj', game: 'blackjack' },
  // permanent
  { id: 'p_first', cat: 'perm', title: 'Перший виграш', desc: 'Виграйте вперше', goal: 1, reward: 50, src: 'all.wins' },
  { id: 'p_hundred', cat: 'perm', title: 'Сотня', desc: 'Зіграйте 100 роздач', goal: 100, reward: 150, src: 'all.plays' },
  { id: 'p_rich', cat: 'perm', title: 'Банкір', desc: 'Накопичте 5 000 фішок', goal: 5000, reward: 200, src: 'all.maxBal' },
  { id: 'p_jack', cat: 'perm', title: 'Джекпот', desc: 'Один виграш від 5 000', goal: 5000, reward: 300, src: 'all.maxWin' },
  { id: 'p_row', cat: 'perm', title: 'Тиждень без пропусків', desc: 'Грайте 7 днів поспіль', goal: 7, reward: 500, src: 'all.row' },
  // friends (permanent)
  { id: 'f_1', cat: 'friends', title: 'Додай друга', desc: 'Друг зіграв першу роздачу', goal: 1, reward: 100, src: 'friends' },
  { id: 'f_3', cat: 'friends', title: 'Додай 3 друзів', desc: '', goal: 3, reward: 300, src: 'friends' },
  { id: 'f_5', cat: 'friends', title: 'Додай 5 друзів', desc: '', goal: 5, reward: 500, src: 'friends' },
  { id: 'f_10', cat: 'friends', title: 'Додай 10 друзів', desc: '', goal: 10, reward: 1000, src: 'friends' },
];
const QUEST_BY_ID = new Map(QUESTS.map((q) => [q.id, q]));
const GAME_LABEL = {
  seka: 'Сєка', ochko: '21', durak: 'Дурак', bura: 'Бура', blackjack: 'Блекджек', poker: 'Покер', plinko: 'Plinko', crash: 'Ракета',
  rocket: 'Ракета', trade: 'Вгору/Вниз', mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo', roulette: 'Рулетка', keno: 'Keno',
  wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти', case: 'Кейс',
};

// ---------- Kyiv calendar ----------
// "shifted" time: the same instant expressed as if Kyiv local time were UTC, so plain division gives local days
function shifted(now) {
  const s = new Date(now).toLocaleString('sv-SE', { timeZone: TZ }); // "2026-12-10 09:50:00"
  return Date.parse(s.replace(' ', 'T') + 'Z');
}
function calendar(now) {
  const sh = shifted(now);
  const day = Math.floor(sh / DAY);
  const dow = (day + 3) % 7;                // Monday = 0 (1970-01-01 was a Thursday)
  const week = day - dow;
  return { day, week, dayMs: (day + 1) * DAY - sh, weekMs: (week + 7) * DAY - sh };
}

const num = (x) => (Number.isFinite(x) ? x : 0);

// the economy knobs the admin panel may change (everything else stays in code)
function defaultConfig() {
  return {
    caseItems: CASE_ITEMS.map(([a, w]) => [a, w]),
    questRewards: Object.fromEntries(QUESTS.map((q) => [q.id, q.reward])),
    ref: { bonus: REF_BONUS, l1: REF_L1 * 100, l2: REF_L2 * 100, minClaim: REF_MIN_CLAIM },   // l1/l2 in percent
  };
}

class Meta {
  constructor({ wallet, now = Date.now, rand }) {
    this.wallet = wallet;
    this.now = now;
    this.live = [];
    this.rand = rand || null;               // tests: (seed) => randInt
    this.cfg = defaultConfig();             // economy knobs; the admin panel overrides them (see setConfig)
    wallet.onHand = (id, entry) => this._onHand(id, entry);
  }

  // ---------- per-user state ----------
  _q(id) {
    const u = this.wallet.get(id);
    const cal = calendar(this.now());
    const q = (u.q = u.q || { day: null, week: null, all: { plays: 0, wins: 0, maxBal: 0, maxWin: 0, row: 0, last: -1 }, claimed: {} });
    if (!q.day || q.day.key !== cal.day) q.day = { key: cal.day, plays: 0, wins: 0, streak: 0, best: 0, games: [], cases: 0 };
    if (!q.week || q.week.key !== cal.week) q.week = { key: cal.week, plays: 0, wins: 0, streak: 0, best: 0, days: [], big: 0, g: {} };
    return { u, q, cal };
  }

  _onHand(id, entry) {
    const { u, q, cal } = this._q(id);
    const won = entry.delta > 0;
    const lost = entry.delta < 0;
    for (const s of [q.day, q.week]) {
      s.plays++;
      if (won) { s.wins++; s.streak++; s.best = Math.max(s.best, s.streak); }
      else if (lost) s.streak = 0;
    }
    if (!q.day.games.includes(entry.game)) q.day.games.push(entry.game);
    if (!q.week.days.includes(cal.day)) q.week.days.push(cal.day);
    for (const [k, list] of Object.entries(GAME_GROUPS)) if (list.includes(entry.game)) q.week.g[k] = (q.week.g[k] || 0) + 1;
    if (entry.delta >= BIG_WIN) q.week.big++;
    const all = q.all;
    all.plays++;
    if (won) all.wins++;
    all.maxWin = Math.max(all.maxWin, entry.delta);
    all.maxBal = Math.max(all.maxBal, u.balance);
    if (cal.day !== all.last) { all.row = cal.day === all.last + 1 ? all.row + 1 : 1; all.last = cal.day; }
    if (entry.delta >= LIVE_MIN) this._live(u, entry.game, entry.delta);
    this._referral(id, u, entry);
    this.wallet._save();
  }

  _live(u, game, win) {
    this.live.unshift({ name: u.name || 'Гравець', ava: u.photo || null, game: GAME_LABEL[game] || game, win, ts: this.now() });
    if (this.live.length > LIVE_KEEP) this.live.length = LIVE_KEEP;
  }

  // ---------- tasks ----------
  _progress(src, { u, q }) {
    const [a, b, c] = src.split('.');
    if (src === 'friends') return (u.kids || []).filter((k) => k.q).length;
    if (a === 'day' && b === 'mix') return q.day.games.length;
    if (a === 'week' && b === 'days') return q.week.days.length;
    if (a === 'week' && b === 'g') return q.week.g[c] || 0;
    if (a === 'all' && b === 'maxBal') return Math.max(q.all.maxBal, u.balance);
    return num(q[a][b]);
  }

  _claimKey(quest, ctx) {
    if (quest.cat === 'daily') return `d${ctx.cal.day}`;
    if (quest.cat === 'weekly' || quest.cat === 'game') return `w${ctx.cal.week}`;
    return 'x';
  }

  quests(id) {
    const ctx = this._q(id);
    const items = QUESTS.map((qd) => {
      const prog = Math.min(qd.goal, this._progress(qd.src, ctx));
      const claimed = ctx.q.claimed[qd.id] === this._claimKey(qd, ctx);
      return { id: qd.id, cat: qd.cat, title: qd.title, desc: qd.desc, game: qd.game, goal: qd.goal, reward: this._reward(qd), prog, state: claimed ? 'done' : prog >= qd.goal ? 'ready' : 'todo' };
    });
    return { items, dayMs: ctx.cal.dayMs, weekMs: ctx.cal.weekMs, ready: items.filter((i) => i.state === 'ready').length };
  }

  readyCount(id) {
    return this.quests(id).ready;
  }

  _reward(qd) {
    const v = this.cfg.questRewards[qd.id];
    return Number.isFinite(v) ? v : qd.reward;
  }

  claimQuest(id, questId) {
    const qd = QUEST_BY_ID.get(questId);
    if (!qd) throw new Error('Невідоме завдання');
    const ctx = this._q(id);
    const key = this._claimKey(qd, ctx);
    if (ctx.q.claimed[qd.id] === key) throw new Error('Нагороду вже забрано');
    if (this._progress(qd.src, ctx) < qd.goal) throw new Error('Завдання ще не виконано');
    ctx.q.claimed[qd.id] = key;
    const reward = this._reward(qd);
    this.wallet.give(id, reward, 'quest');
    return reward;
  }

  // ---------- the daily case ----------
  _caseSeed(u) {
    u.case = u.case || {};
    if (!u.case.seed) u.case.seed = newSeed();
    return u.case.seed;
  }

  caseStatus(id) {
    const { u, cal } = this._q(id);
    const used = u.case?.day === cal.day;
    const seed = this._caseSeed(u);
    const total = this.cfg.caseItems.reduce((s, [, w]) => s + w, 0);
    return {
      available: !used, waitMs: used ? cal.dayMs : 0, hash: seedHash(seed),
      items: this.cfg.caseItems.map(([amount, w]) => ({ amount, chance: Math.round((w / total) * 10000) / 100 })),
    };
  }

  caseOpen(id) {
    const { u, q, cal } = this._q(id);
    if (u.case?.day === cal.day) throw new Error('Кейс уже відкрито сьогодні');
    const seed = this._caseSeed(u);
    const total = this.cfg.caseItems.reduce((s, [, w]) => s + w, 0);
    const r = (this.rand ? this.rand(seed) : seededRandInt(seed))(total);
    let acc = 0;
    const items = this.cfg.caseItems;
    let index = items.length - 1;
    for (let i = 0; i < items.length; i++) { acc += items[i][1]; if (r < acc) { index = i; break; } }
    const amount = items[index][0];
    const res = { index, amount, seed, hash: seedHash(seed), roll: r };
    u.case = { day: cal.day, seed: newSeed() };       // commit the next seed right away
    q.day.cases++;
    this.wallet.give(id, amount, 'daily_case');
    if (amount >= BIG_WIN) this._live(u, 'case', amount);
    this.wallet._save();
    return res;
  }

  // ---------- referrals ----------
  // called once, for a brand new player that opened the app through an invite link
  attach(id, refId) {
    refId = String(refId || '').slice(0, 40);
    if (!refId || refId === id || !this.wallet.users.has(refId)) return false;
    const u = this.wallet.get(id);
    if (u.ref) return false;
    u.ref = { by: refId, ts: this.now() };
    const inv = this.wallet.get(refId);
    inv.kids = inv.kids || [];
    if (!inv.kids.some((k) => k.id === id)) inv.kids.push({ id, name: u.name || 'Гравець', ts: this.now(), q: false, earned: 0 });
    this.wallet._save();
    return true;
  }

  _refAdd(inviterId, amount, kidId, fromBets) {
    const inv = this.wallet.get(inviterId);
    inv.refBal = num(inv.refBal) + amount;
    inv.refTotal = num(inv.refTotal) + amount;
    if (fromBets) inv.refBets = num(inv.refBets) + amount;
    const kid = (inv.kids || []).find((k) => k.id === kidId);
    if (kid) kid.earned = num(kid.earned) + amount;
  }

  _referral(id, u, entry) {
    if (!u.ref) return;
    const l1 = u.ref.by;
    const inv = this.wallet.users.get(l1);
    if (!inv) return;
    const kid = (inv.kids || []).find((k) => k.id === id);
    if (kid && !kid.q) {
      kid.q = true;
      this._refAdd(l1, this.cfg.ref.bonus, id, false);
    }
    const wager = Math.max(0, num(entry.ante));
    if (!wager) return;
    this._refAdd(l1, wager * (this.cfg.ref.l1 / 100), id, true);
    const l2 = inv.ref?.by;
    if (l2 && this.wallet.users.has(l2)) this._refAdd(l2, wager * (this.cfg.ref.l2 / 100), l1, true);
  }

  friends(id) {
    const u = this.wallet.get(id);
    const kids = (u.kids || []).map((k) => ({ name: k.name, ava: this.wallet.users.get(k.id)?.photo || null, q: !!k.q, earned: Math.floor(num(k.earned)), ts: k.ts }));
    let level2 = 0;
    const mine = new Set((u.kids || []).map((k) => k.id));
    for (const o of this.wallet.users.values()) if (o.ref && mine.has(o.ref.by)) level2++;
    return {
      refBalance: Math.floor(num(u.refBal)), min: this.cfg.ref.minClaim, kids,
      stats: { invited: kids.length, active: kids.filter((k) => k.q).length, level2, total: Math.floor(num(u.refTotal)), fromBets: Math.floor(num(u.refBets)) },
      rules: { bonus: this.cfg.ref.bonus, l1: this.cfg.ref.l1, l2: this.cfg.ref.l2 },
    };
  }

  claimRef(id) {
    const u = this.wallet.get(id);
    const amount = Math.floor(num(u.refBal));
    if (amount < this.cfg.ref.minClaim) throw new Error(`Мінімум для виведення — ${this.cfg.ref.minClaim}`);
    u.refBal = num(u.refBal) - amount;
    this.wallet.give(id, amount, 'referral');
    return amount;
  }

  // ---------- economy config (admin) ----------
  getConfig() {
    return JSON.parse(JSON.stringify(this.cfg));
  }

  // validates a whole or partial config and applies it; throws a Ukrainian message on bad input
  setConfig(patch) {
    const next = this.getConfig();
    if (patch.caseItems !== undefined) {
      const items = patch.caseItems;
      if (!Array.isArray(items) || items.length < 2 || items.length > 16) throw new Error('Кейс: від 2 до 16 призів');
      const clean = items.map((it) => [Math.floor(Number(it[0])), Math.floor(Number(it[1]))]);
      for (const [a, w] of clean) {
        if (!(a >= 1 && a <= 100000)) throw new Error('Кейс: приз від 1 до 100 000');
        if (!(w >= 1 && w <= 1000000)) throw new Error('Кейс: вага від 1 до 1 000 000');
      }
      next.caseItems = clean;
    }
    if (patch.questRewards !== undefined) {
      for (const [id, v] of Object.entries(patch.questRewards || {})) {
        if (!QUEST_BY_ID.has(id)) throw new Error('Невідоме завдання: ' + id);
        const n = Math.floor(Number(v));
        if (!(n >= 0 && n <= 100000)) throw new Error('Нагорода завдання від 0 до 100 000');
        next.questRewards[id] = n;
      }
    }
    if (patch.ref !== undefined) {
      const r = patch.ref || {};
      const pick = (k, min, max, label) => {
        if (r[k] === undefined) return;
        const n = Number(r[k]);
        if (!(n >= min && n <= max)) throw new Error(`${label}: від ${min} до ${max}`);
        next.ref[k] = n;
      };
      pick('bonus', 0, 100000, 'Бонус за друга');
      pick('l1', 0, 20, 'Відсоток 1-го рівня');
      pick('l2', 0, 20, 'Відсоток 2-го рівня');
      pick('minClaim', 1, 1000000, 'Мінімум для виведення');
      next.ref.bonus = Math.floor(next.ref.bonus);
      next.ref.minClaim = Math.floor(next.ref.minClaim);
    }
    this.cfg = next;
    return this.getConfig();
  }

  liveFeed(limit = 10) {
    return this.live.slice(0, limit);
  }
}

module.exports = { Meta, QUESTS, CASE_ITEMS, calendar, defaultConfig, REF_BONUS, REF_MIN_CLAIM };
