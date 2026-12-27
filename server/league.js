// «Ліга»: the weekly leaderboard (net winnings, Kyiv week, top 10 get chips), the 7-day streak bonus and the achievements.
// Rewards from the league and the streak are plain chips; achievements are cosmetic badges (no chips).
'use strict';
const fs = require('fs');
const path = require('path');
const { calendar } = require('./meta');
const { xpOf, rankOf } = require('./rank');

const PRIZES = [20000, 10000, 5000, 3000, 2000, 1500, 1000, 1000, 500, 500];
const MIN_HANDS = 30;                 // hands in the week to be eligible for a prize
const STREAK = [100, 150, 200, 300, 400, 600, 1000];   // day 1..7, then the cycle starts again
const BOARD_SHOW = 10;

const ACH = [
  { id: 'first_win', title: 'Перша перемога', desc: 'Виграйте будь-яку роздачу', goal: 1 },
  { id: 'hands_100', title: 'Сотня', desc: 'Зіграйте 100 роздач', goal: 100 },
  { id: 'hands_1000', title: 'Тисячник', desc: 'Зіграйте 1 000 роздач', goal: 1000 },
  { id: 'wins_50', title: 'П\u2019ятдесят перемог', desc: 'Виграйте 50 роздач', goal: 50 },
  { id: 'run_5', title: 'Серія успіху', desc: '5 перемог поспіль', goal: 5 },
  { id: 'big_5000', title: 'Великий куш', desc: 'Один виграш від 5 000', goal: 5000 },
  { id: 'x10', title: 'Множник ×10', desc: 'Виграш удесятеро більший за ставку', goal: 1 },
  { id: 'explorer', title: 'Дослідник', desc: 'Зіграйте у 6 різних ігор', goal: 6 },
  { id: 'rank_5', title: 'Майстер', desc: 'Досягніть 5-го рангу', goal: 5 },
  { id: 'login_7', title: 'Тиждень поспіль', desc: 'Заберіть бонус 7 днів підряд', goal: 7 },
  { id: 'marathon', title: 'Марафон', desc: '30 роздач за одну добу', goal: 30 },
  { id: 'top10', title: 'Топ тижня', desc: 'Потрапте в десятку Ліги тижня', goal: 1 },
];

class League {
  constructor({ wallet, now = () => Date.now(), file = null, emit = () => false, exclude = () => false }) {
    this.wallet = wallet;
    this.now = now;
    this.file = file;
    this.emit = emit;           // (userId, message) => false when the player is offline
    this.exclude = exclude;     // banned players and admins don't take part
    this.state = { cur: calendar(now()).week, last: null };
    try { if (file && fs.existsSync(file)) this.state = { ...this.state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (e) { console.error('league.json unreadable:', e.message); }
    this._timer = setInterval(() => { try { this._tick(); } catch (e) { console.error('league tick failed', e.message); } }, 60 * 1000);
    this._timer.unref?.();
    this._tick();
  }

  _persist() {
    if (!this.file) return;
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.state)); } catch (e) { console.error('league save failed', e.message); }
  }

  close() { clearInterval(this._timer); }

  // ---------- weekly league ----------
  _week(u) {
    const cal = calendar(this.now());
    if (!u.lg || u.lg.wk !== cal.week) { if (u.lg && u.lg.wk === this.state.cur) this._tick(); u.lg = { wk: cal.week, net: 0, hands: 0 }; }
    return u.lg;
  }

  _standings(week) {
    const rows = [];
    for (const [id, u] of this.wallet.users) {
      if (!u.lg || u.lg.wk !== week || this.exclude(id)) continue;
      rows.push({ id, u, net: Math.floor(u.lg.net), hands: u.lg.hands });
    }
    return rows.filter((r) => r.hands >= MIN_HANDS && r.net > 0).sort((a, b) => b.net - a.net || (a.u.created || 0) - (b.u.created || 0));
  }

  // closes finished weeks: pays the prizes before the first hand of the new week overwrites anybody's counters
  _tick() {
    const week = calendar(this.now()).week;
    while (this.state.cur < week) {
      const top = this._standings(this.state.cur).slice(0, PRIZES.length);
      const winners = top.map((r, i) => {
        this.wallet.give(r.id, PRIZES[i], 'tournament');
        r.u.lgNote = { week: this.state.cur, pos: i + 1, prize: PRIZES[i], net: r.net };
        this._ach(r.id).top10 = (this._ach(r.id).top10 || 0) + 1;
        this._check(r.id);
        this.emit(r.id, { t: 'lgPrize', pos: i + 1, prize: PRIZES[i] });
        return { name: r.u.name || 'Гравець', ava: r.u.photo || null, net: r.net, prize: PRIZES[i] };
      });
      this.state.last = { week: this.state.cur, winners };
      this.state.cur += 7;
      this._persist();
      this.wallet._save();
    }
  }

  // ---------- achievements ----------
  _ach(id) {
    const u = this.wallet.get(id);
    return (u.ach = u.ach || { done: {}, games: [], run: 0, bestRun: 0, x10: 0, day: 0, dayN: 0, maxDay: 0, top10: 0, last: null });
  }

  _progress(id, a) {
    const u = this.wallet.get(id), st = u.stats || {};
    return {
      first_win: st.wins || 0, hands_100: st.hands || 0, hands_1000: st.hands || 0, wins_50: st.wins || 0,
      run_5: a.bestRun, big_5000: st.best || 0, x10: a.x10, explorer: a.games.length,
      rank_5: rankOf(xpOf(u)).lv, login_7: u.dl?.max || 0, marathon: a.maxDay, top10: a.top10,
    };
  }

  _check(id) {
    const a = this._ach(id), prog = this._progress(id, a), fresh = [];
    for (const d of ACH) {
      if (!a.done[d.id] && prog[d.id] >= d.goal) { a.done[d.id] = this.now(); a.last = d.id; fresh.push(d.id); }
    }
    if (fresh.length) {
      this.wallet._save(id);
      this.emit(id, { t: 'ach', items: fresh.map((x) => ({ id: x, title: ACH.find((d) => d.id === x).title })) });
    }
    return fresh;
  }

  achievements(id) {
    const a = this._ach(id), prog = this._progress(id, a);
    return ACH.map((d) => ({ ...d, prog: Math.min(d.goal, prog[d.id]), done: a.done[d.id] || 0 }));
  }

  badge(id) {      // the badge shown at the table: the latest unlocked one
    const a = this.wallet.users.get(id)?.ach;
    return a?.last ? ACH.findIndex((d) => d.id === a.last) + 1 : 0;
  }

  // ---------- hand hook ----------
  onHand(id, entry) {
    const u = this.wallet.get(id);
    if (!this.exclude(id)) {        // banned players and admins collect badges but stay out of the league
      const lg = this._week(u);
      lg.net += entry.delta;
      lg.hands++;
    }
    const a = this._ach(id);
    const day = calendar(this.now()).day;
    if (a.day !== day) { a.day = day; a.dayN = 0; }
    a.dayN++;
    a.maxDay = Math.max(a.maxDay, a.dayN);
    if (entry.delta > 0) { a.run++; a.bestRun = Math.max(a.bestRun, a.run); } else if (entry.delta < 0) a.run = 0;
    if (entry.ante >= 10 && entry.delta >= entry.ante * 9) a.x10 = 1;
    if (entry.game && !a.games.includes(entry.game)) a.games.push(entry.game);
    this._check(id);
  }

  // ---------- login streak ----------
  streak(id) {
    const u = this.wallet.get(id), day = calendar(this.now()).day;
    const d = u.dl || { n: 0, last: -9, max: 0 };
    const alive = d.last === day || d.last === day - 1;
    const n = alive ? (d.n >= 7 && d.last !== day ? 0 : d.n) : 0;
    const claimed = d.last === day;
    return { n, claimed, next: claimed ? null : n + 1, rewards: STREAK, today: claimed ? STREAK[n - 1] : STREAK[n] };
  }

  claimStreak(id) {
    const s = this.streak(id);
    if (s.claimed) throw new Error('Сьогоднішній бонус уже отримано');
    const u = this.wallet.get(id), day = calendar(this.now()).day;
    const n = s.n + 1, reward = STREAK[n - 1];
    u.dl = { n, last: day, max: Math.max(u.dl?.max || 0, n) };
    this.wallet.give(id, reward, 'streak');
    this._check(id);
    this.wallet._save(id);
    return { n, reward };
  }

  // ---------- views ----------
  board(id) {
    this._tick();
    const cal = calendar(this.now());
    const rows = this._standings(cal.week);
    const lv = (r) => rankOf(xpOf(r.u)).lv;
    const top = rows.slice(0, BOARD_SHOW).map((r, i) => ({ pos: i + 1, name: r.u.name || 'Гравець', ava: r.u.photo || null, net: r.net, lv: lv(r), prize: PRIZES[i] || 0, me: r.id === id }));
    const idx = rows.findIndex((r) => r.id === id);
    const mine = this.wallet.users.get(id)?.lg;
    const mineNow = mine && mine.wk === cal.week ? mine : { net: 0, hands: 0 };
    const note = this.wallet.users.get(id)?.lgNote || null;
    return {
      week: cal.week, weekMs: cal.weekMs, prizes: PRIZES, minHands: MIN_HANDS, top,
      me: { pos: idx >= 0 ? idx + 1 : 0, net: Math.floor(mineNow.net), hands: mineNow.hands, eligible: mineNow.hands >= MIN_HANDS, excluded: this.exclude(id) },
      last: this.state.last, note,
    };
  }

  ackNote(id) { const u = this.wallet.users.get(id); if (u && u.lgNote) { delete u.lgNote; this.wallet._save(id); } }
}

module.exports = { League, ACH, PRIZES, STREAK, MIN_HANDS };
