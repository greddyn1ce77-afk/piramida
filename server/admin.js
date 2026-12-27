// Admin layer: who may open the panel (env ADMIN_IDS), bans, per-game maintenance, economy overrides,
// the in-app announcement, the Telegram broadcast, daily statistics and the audit log.
// Everything that must survive a restart lives in one JSON file next to wallet.json.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { calendar, QUESTS, defaultConfig } = require('./meta');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 60;
const LOG_MAX = 500;
const ANN_MAX = 200;
const BC_MAX = 1000;
const BC_GAP_MS = 55;                    // ~18 messages per second, under Telegram's 30/s limit

const GAME_LABEL = {
  seka: 'Сєка', ochko: '21 (Очко)', poker: 'Покер', blackjack: 'Блекджек', bura: 'Бура', durak: 'Дурак',
  plinko: 'Plinko', rocket: 'Ракета', trade: 'Вгору/Вниз', mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo',
  roulette: 'Рулетка', keno: 'Keno', wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти',
};
// recordHand uses some other names than the tiles do
const HAND_GAME = { crash: 'rocket' };

// "728154755" -> "tg728154755"; dev ids ("dev1") stay as they are
function parseAdminIds(raw) {
  return new Set(String(raw || '').split(/[,\s;]+/).filter(Boolean).map((x) => (/^\d+$/.test(x) ? 'tg' + x : x)));
}

const dayLabel = (day) => new Date(day * DAY).toISOString().slice(0, 10);

class Admin {
  constructor({ wallet, meta, file, adminIds, now = Date.now, tgSend = null }) {
    this.wallet = wallet;
    this.meta = meta;
    this.file = file || null;
    this.ids = adminIds instanceof Set ? adminIds : parseAdminIds(adminIds);
    this.now = now;
    this.tgSend = tgSend;                // async (chatId, text) -> { ok, blocked?, retry?, error? }
    this.bc = null;                      // the last / running broadcast
    this._timer = null;
    this.state = { bans: {}, maint: {}, ann: { text: '', on: false, ts: 0 }, cfg: null, daily: {}, log: [] };
    if (this.file && fs.existsSync(this.file)) {
      try { Object.assign(this.state, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) { console.error('admin load failed', e.message); }
    }
    if (this.state.cfg) {
      try { this.meta.setConfig(this.state.cfg); } catch (e) { console.error('saved economy config rejected', e.message); }
    }
  }

  isAdmin(id) { return this.ids.has(id); }

  // ---------- persistence ----------
  _save() {
    if (!this.file || this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(this.state));
      } catch (e) { console.error('admin save failed', e.message); }
    }, 500);
    this._timer.unref?.();
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.state));
  }

  // ---------- statistics ----------
  _bucket(ts = this.now()) {
    const day = calendar(ts).day;
    const key = dayLabel(day);
    const d = this.state.daily;
    if (!d[key]) {
      d[key] = { new: 0, hands: 0, turnover: 0, profit: 0, act: {}, g: {} };
      const keys = Object.keys(d).sort();
      while (keys.length > KEEP_DAYS) delete d[keys.shift()];
    }
    return d[key];
  }

  onNew(id) { this._bucket().new++; this.touch(id); }

  touch(id) {
    this._bucket().act[id] = 1;
    const u = this.wallet.users.get(id);
    if (u) { u.seen = this.now(); this.wallet._save(); }
    this._save();
  }

  onHand(id, entry) {
    const b = this._bucket(entry.ts || this.now());
    const game = HAND_GAME[entry.game] || entry.game;
    const ante = Math.max(0, Number(entry.ante) || 0);
    const delta = Number(entry.delta) || 0;
    b.hands++; b.turnover += ante; b.profit -= delta;
    b.act[id] = 1;
    const g = (b.g[game] = b.g[game] || { hands: 0, turnover: 0, profit: 0 });
    g.hands++; g.turnover += ante; g.profit -= delta;
    const u = this.wallet.users.get(id);
    if (u) u.net = (u.net || 0) + delta;
    this._save();
  }

  overview(online) {
    const days = [];
    const today = calendar(this.now()).day;
    const byGame = {};
    let weekNew = 0, monthNew = 0;
    for (let i = 13; i >= 0; i--) {
      const key = dayLabel(today - i);
      const b = this.state.daily[key] || { new: 0, hands: 0, turnover: 0, profit: 0, act: {}, g: {} };
      days.push({ date: key, new: b.new, active: Object.keys(b.act).length, hands: b.hands, turnover: Math.round(b.turnover), profit: Math.round(b.profit) });
      for (const [g, v] of Object.entries(b.g)) {
        const t = (byGame[g] = byGame[g] || { game: g, label: GAME_LABEL[g] || g, hands: 0, turnover: 0, profit: 0 });
        t.hands += v.hands; t.turnover += v.turnover; t.profit += v.profit;
      }
    }
    for (let i = 0; i < 30; i++) {
      const b = this.state.daily[dayLabel(today - i)];
      if (!b) continue;
      monthNew += b.new;
      if (i < 7) weekNew += b.new;
    }
    let chips = 0;
    const rows = [];
    for (const [id, u] of this.wallet.users) {
      chips += u.balance || 0;
      rows.push({ id, name: u.name || id, net: Math.round(u.net || 0), balance: u.balance || 0 });
    }
    const topWin = rows.filter((r) => r.net > 0).sort((a, b) => b.net - a.net).slice(0, 10);
    const topBal = rows.slice().sort((a, b) => b.balance - a.balance).slice(0, 5);
    const last = days[days.length - 1];
    return {
      db: this.wallet.dbStatus(),
      online, users: this.wallet.users.size, chips, banned: Object.keys(this.state.bans).length,
      newToday: last.new, newWeek: weekNew, newMonth: monthNew, activeToday: last.active,
      days, byGame: Object.values(byGame).map((g) => ({ ...g, turnover: Math.round(g.turnover), profit: Math.round(g.profit) })).sort((a, b) => b.turnover - a.turnover),
      topWin, topBal,
    };
  }

  // ---------- players ----------
  search(q, limit = 20) {
    q = String(q || '').trim().toLowerCase();
    const out = [];
    for (const [id, u] of this.wallet.users) {
      if (q && !id.toLowerCase().includes(q) && !String(u.name || '').toLowerCase().includes(q)) continue;
      out.push({ id, name: u.name || id, balance: u.balance || 0, hands: u.stats?.hands || 0, seen: u.seen || 0, banned: !!this.state.bans[id] });
    }
    out.sort((a, b) => b.seen - a.seen || b.balance - a.balance);
    return { total: out.length, items: out.slice(0, limit) };
  }

  player(id, online) {
    const u = this.wallet.users.get(id);
    if (!u) throw new Error('Гравця не знайдено');
    const by = u.ref?.by;
    const kids = u.kids || [];
    return {
      id, name: u.name || id, balance: u.balance || 0, stars: Math.floor(u.stars || 0), created: u.created || 0, seen: u.seen || 0, online: !!online,
      stats: u.stats || { hands: 0, wins: 0, best: 0 }, net: Math.round(u.net || 0),
      history: (u.history || []).slice(0, 15),
      ref: { by: by || null, byName: by ? this.wallet.users.get(by)?.name || by : null, kids: kids.length, active: kids.filter((k) => k.q).length, total: Math.floor(u.refTotal || 0), balance: Math.floor(u.refBal || 0) },
      ban: this.state.bans[id] || null,
    };
  }

  adjust(adminId, id, amount, reason, cur = 'demo') {
    const w = cur === 'stars' ? this.wallet.stars : this.wallet;
    const u = this.wallet.users.get(id);
    if (!u) throw new Error('Гравця не знайдено');
    amount = Math.trunc(Number(amount));
    if (!amount || Math.abs(amount) > 1000000) throw new Error('Сума від 1 до 1 000 000 (мінус — забрати)');
    const why = `admin:${String(reason || '').trim().slice(0, 60)}`;   // the ledger keeps the reason
    if (amount > 0) w.give(id, amount, why);
    else amount = -w.take(id, -amount, why);
    this.log(adminId, amount > 0 ? 'give' : 'take', id, { amount, cur, reason: String(reason || '').slice(0, 100), balance: w.balance(id) });
    return { amount, balance: w.balance(id), cur };
  }

  // Manual balance changes take two steps: prepare (validated, needs a reason) → confirm with the token.
  prepareAdjust(adminId, id, amount, reason, cur = 'demo') {
    cur = cur === 'stars' ? 'stars' : 'demo';
    const w = cur === 'stars' ? this.wallet.stars : this.wallet;
    const u = this.wallet.users.get(id);
    if (!u) throw new Error('Гравця не знайдено');
    amount = Math.trunc(Number(amount));
    if (!amount || Math.abs(amount) > 1000000) throw new Error('Сума від 1 до 1 000 000 (мінус — забрати)');
    reason = String(reason || '').trim().slice(0, 100);
    if (reason.length < 3) throw new Error('Вкажіть причину (мінімум 3 символи)');
    const token = crypto.randomBytes(9).toString('hex');
    this._pending = this._pending || new Map();
    for (const [t, p] of this._pending) if (p.exp < this.now()) this._pending.delete(t);
    this._pending.set(token, { adminId, id, amount, reason, cur, exp: this.now() + 2 * 60 * 1000 });
    const bal = w.balance(id);
    const after = Math.max(0, bal + amount);
    return { token, id, name: u.name || id, amount, reason, cur, balance: bal, after };
  }

  confirmAdjust(adminId, token) {
    const p = this._pending?.get(token);
    if (!p || p.adminId !== adminId || p.exp < this.now()) throw new Error('Підтвердження застаріло, почніть спочатку');
    this._pending.delete(token);
    const r = this.adjust(adminId, p.id, p.amount, p.reason, p.cur);
    return { id: p.id, ...r };
  }

  isBanned(id) { return this.state.bans[id] || null; }

  // ---------- anti-fraud ----------
  // A hashed (not raw) IP and user agent of the last connection; used only to spot linked accounts.
  fingerprint(id, req) {
    try {
      const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
      const ip = fwd || req?.socket?.remoteAddress || '';
      const ua = String(req?.headers?.['user-agent'] || '');
      const h = (s) => crypto.createHash('sha256').update(`piramida:${s}`).digest('hex').slice(0, 12);
      const u = this.wallet.users.get(id);
      if (u) { u.dev = { ip: h(ip), ua: h(ua), ts: this.now() }; this.wallet._save(id); }
    } catch { /* best effort */ }
  }

  // Suspicious patterns for the admin to review. Nothing here blocks anyone automatically.
  flags() {
    const out = [];
    const users = [...this.wallet.users].filter(([id]) => !this.ids.has(id));
    const name = (id, u) => ({ id, name: u.name || id });
    const group = (keyFn) => {
      const m = new Map();
      for (const [id, u] of users) { const k = keyFn(u); if (k) (m.get(k) || m.set(k, []).get(k)).push([id, u]); }
      return [...m.values()];
    };
    for (const g of group((u) => u.dev && `${u.dev.ip}:${u.dev.ua}`)) {
      if (g.length >= 2) out.push({ kind: 'device', level: g.length >= 3 ? 'high' : 'mid', title: `Один пристрій і мережа: ${g.length} акаунти`, players: g.map(([id, u]) => name(id, u)) });
    }
    const day = 24 * 60 * 60 * 1000;
    for (const g of group((u) => u.dev && u.dev.ip)) {
      const fresh = g.filter(([, u]) => this.now() - (u.created || 0) < day);
      if (fresh.length >= 5) out.push({ kind: 'burst', level: 'high', title: `${fresh.length} нових акаунтів з однієї мережі за добу`, players: fresh.map(([id, u]) => name(id, u)) });
    }
    for (const [id, u] of users) {
      const dev = u.dev, by = u.ref?.by, inv = by && this.wallet.users.get(by);
      if (dev && inv?.dev && inv.dev.ip === dev.ip && inv.dev.ua === dev.ua) {
        out.push({ kind: 'selfref', level: 'mid', title: 'Запрошений з пристрою того, хто запросив', players: [name(id, u), name(by, inv)] });
      }
      const st = u.stats || {};
      if ((st.hands || 0) >= 30 && (st.wins || 0) / st.hands >= 0.8) out.push({ kind: 'winrate', level: 'mid', title: `Аномально багато перемог: ${Math.round((st.wins / st.hands) * 100)}% за ${st.hands} роздач`, players: [name(id, u)] });
      if ((u.net || 0) >= 20000) out.push({ kind: 'bigwin', level: 'mid', title: `Великий виграш за весь час: +${Math.round(u.net)}`, players: [name(id, u)] });
    }
    const rank = { high: 0, mid: 1 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]).slice(0, 100);
  }

  ban(adminId, id, reason) {
    if (!this.wallet.users.has(id)) throw new Error('Гравця не знайдено');
    if (this.ids.has(id)) throw new Error('Адміна банити не можна');
    reason = String(reason || '').slice(0, 100);
    this.state.bans[id] = { ts: this.now(), by: adminId, reason };
    this.log(adminId, 'ban', id, { reason });
  }

  unban(adminId, id) {
    if (!this.state.bans[id]) throw new Error('Гравець не в бані');
    delete this.state.bans[id];
    this.log(adminId, 'unban', id, {});
  }

  // ---------- maintenance ----------
  isDown(game) { return !!this.state.maint[HAND_GAME[game] || game]; }
  maintList() { return Object.keys(this.state.maint).filter((g) => this.state.maint[g]); }
  games() { return Object.entries(GAME_LABEL).map(([id, label]) => ({ id, label, down: this.isDown(id) })); }

  setMaint(adminId, game, on) {
    if (!GAME_LABEL[game]) throw new Error('Невідома гра');
    if (on) this.state.maint[game] = true; else delete this.state.maint[game];
    this.log(adminId, on ? 'maint_on' : 'maint_off', null, { game });
  }

  // ---------- economy ----------
  economy() {
    return { cfg: this.meta.getConfig(), quests: QUESTS.map((q) => ({ id: q.id, cat: q.cat, title: q.title, def: q.reward })) };
  }

  setEconomy(adminId, patch) {
    const before = JSON.stringify(this.meta.getConfig());
    const cfg = this.meta.setConfig(patch || {});
    this.state.cfg = cfg;
    if (JSON.stringify(cfg) !== before) this.log(adminId, 'economy', null, { parts: Object.keys(patch || {}) });
    this._save();
    return cfg;
  }

  resetEconomy(adminId) {
    this.meta.cfg = defaultConfig();
    this.state.cfg = null;
    this.log(adminId, 'economy_reset', null, {});
    return this.meta.getConfig();
  }

  // ---------- announcement ----------
  announcement() { return this.state.ann; }
  publicAnnouncement() { return this.state.ann.on && this.state.ann.text ? { text: this.state.ann.text, ts: this.state.ann.ts } : null; }

  setAnnouncement(adminId, text, on) {
    text = String(text || '').trim().slice(0, ANN_MAX);
    if (on && !text) throw new Error('Напишіть текст оголошення');
    this.state.ann = { text, on: !!on, ts: this.now() };
    this.log(adminId, on ? 'ann_on' : 'ann_off', null, { text });
    return this.state.ann;
  }

  // ---------- broadcast ----------
  _recipients() {
    const out = [];
    for (const [id, u] of this.wallet.users) {
      if (!/^tg\d+$/.test(id) || u.noTg || this.state.bans[id]) continue;
      out.push(id);
    }
    return out;
  }

  bcPreview(text) {
    text = this._bcText(text);
    return { text, count: this._recipients().length };
  }

  _bcText(text) {
    text = String(text || '').trim();
    if (!text) throw new Error('Напишіть текст розсилки');
    if (text.length > BC_MAX) throw new Error(`Текст довший за ${BC_MAX} символів`);
    return text;
  }

  async bcTest(adminId, text) {
    text = this._bcText(text);
    if (!this.tgSend) throw new Error('Бот не налаштований (BOT_TOKEN)');
    if (!/^tg\d+$/.test(adminId)) throw new Error('Тест працює лише для справжнього Telegram-акаунта');
    const r = await this.tgSend(adminId.slice(2), '🧪 Тест розсилки\n\n' + text);
    if (!r.ok) throw new Error('Telegram не доставив тест: ' + (r.error || 'невідома помилка') + '. Спершу натисніть Start у боті.');
    return { ok: true };
  }

  // confirm = the recipient count the admin saw in the preview; a changed count means "look again"
  bcStart(adminId, text, confirm) {
    text = this._bcText(text);
    if (!this.tgSend) throw new Error('Бот не налаштований (BOT_TOKEN)');
    if (this.bc?.running) throw new Error('Розсилка вже триває');
    const ids = this._recipients();
    if (Number(confirm) !== ids.length) throw new Error(`Кількість одержувачів змінилась (тепер ${ids.length}). Перегляньте ще раз.`);
    if (!ids.length) throw new Error('Немає кому надсилати');
    this.bc = { ts: this.now(), by: adminId, text, total: ids.length, sent: 0, blocked: 0, failed: 0, running: true };
    this.log(adminId, 'broadcast', null, { total: ids.length, text: text.slice(0, 80) });
    this._runBc(ids, text, this.bc);
    return this.bcStatus();
  }

  async _runBc(ids, text, bc) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const id of ids) {
      let r = await this.tgSend(id.slice(2), text);
      if (!r.ok && r.retry) { await sleep(Math.min(r.retry, 30) * 1000); r = await this.tgSend(id.slice(2), text); }
      if (r.ok) bc.sent++;
      else if (r.blocked) { bc.blocked++; const u = this.wallet.users.get(id); if (u) u.noTg = true; }
      else bc.failed++;
      await sleep(BC_GAP_MS);
    }
    bc.running = false;
    this.wallet._save();
    this._save();
  }

  bcStatus() { return this.bc ? { ...this.bc, text: undefined } : null; }

  // ---------- audit log ----------
  log(adminId, action, target, details) {
    const name = this.wallet.users.get(adminId)?.name || adminId;
    const tname = target ? this.wallet.users.get(target)?.name || target : null;
    this.state.log.unshift({ ts: this.now(), admin: adminId, adminName: name, action, target, targetName: tname, details });
    if (this.state.log.length > LOG_MAX) this.state.log.length = LOG_MAX;
    this._save();
  }

  logList(limit = 100) { return this.state.log.slice(0, limit); }
}

module.exports = { Admin, parseAdminIds, GAME_LABEL };
