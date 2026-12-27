// Responsible gaming: a daily net-loss limit, a daily time limit and self-exclusion (pause).
// Lowering a limit applies at once; raising or removing one takes effect after RAISE_DELAY_MS.
// "Loss" = chips taken for tables/bets minus chips returned (cash-outs, wins) today, so winning doesn't use it up.
'use strict';
const { calendar } = require('./meta');

const RAISE_DELAY_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PAUSE_DAYS = [1, 7, 30];
const LOSS_MAX = 1000000;
const MINS_MAX = 24 * 60;
const SPEND = new Set(['buy_in', 'rebuy', 'rocket_bet', 'solo_bet']);
const RETURN = new Set(['cash_out', 'rocket_win', 'solo_win']);

const fmtTime = (ts) => new Date(ts).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

class ResponsibleGaming {
  constructor(wallet, now = () => Date.now()) {
    this.wallet = wallet;
    this.now = now;
    wallet.onMoney = (id, delta, reason, cur) => this._money(id, delta, reason, cur);
  }

  _rg(id) {
    const u = this.wallet.get(id);
    const now = this.now();
    const day = calendar(now).day;
    const r = (u.rg = u.rg || { lim: { loss: null, mins: null }, pend: {}, pause: 0, day, net: 0, snet: 0, ms: 0, sess: null });
    if (r.day !== day) {              // a new Kyiv day: the counters start over
      r.day = day; r.net = 0; r.snet = 0; r.ms = 0;
      if (r.sess) r.sess = now - (DAY_MS - calendar(now).dayMs);   // the open session continues from midnight
    }
    for (const k of ['loss', 'mins']) {   // delayed increases that have matured
      const p = r.pend[k];
      if (p && p.at <= now) { r.lim[k] = p.v; delete r.pend[k]; }
    }
    return r;
  }

  _money(id, delta, reason, cur = 'demo') {
    if (!SPEND.has(reason) && !RETURN.has(reason)) return;
    const r = this._rg(id);
    if (cur === 'stars') r.snet = (r.snet || 0) - delta; else r.net -= delta;   // take → delta < 0 → spend grows
    this.wallet._save(id);
  }

  open(id) { const r = this._rg(id); if (!r.sess) { r.sess = this.now(); this.wallet._save(id); } }
  close(id) {
    const r = this._rg(id);
    if (r.sess) { r.ms += Math.max(0, this.now() - r.sess); r.sess = null; this.wallet._save(id); }
  }

  _usedMs(r) { return r.ms + (r.sess ? Math.max(0, this.now() - r.sess) : 0); }

  state(id, cur = 'demo') {
    const r = this._rg(id), now = this.now();
    const net = cur === 'stars' ? (r.snet || 0) : r.net;
    return {
      loss: r.lim.loss, mins: r.lim.mins,
      pend: Object.fromEntries(Object.entries(r.pend).map(([k, p]) => [k, { v: p.v, at: p.at, when: fmtTime(p.at) }])),
      pause: r.pause > now ? r.pause : 0, pauseText: r.pause > now ? fmtTime(r.pause) : '',
      usedLoss: Math.max(0, Math.floor(net)), usedMins: Math.floor(this._usedMs(r) / 60000),
    };
  }

  // throws when the player may not start new play right now
  check(id, cur = 'demo') {
    const r = this._rg(id), now = this.now();
    const net = cur === 'stars' ? (r.snet || 0) : r.net;
    if (r.pause > now) throw new Error(`Ви взяли паузу до ${fmtTime(r.pause)}`);
    if (r.lim.loss != null && net >= r.lim.loss) throw new Error('Денний ліміт збитків вичерпано. Повертайтеся завтра');
    if (r.lim.mins != null && this._usedMs(r) >= r.lim.mins * 60000) throw new Error('Денний ліміт часу вичерпано. Повертайтеся завтра');
  }

  blocked(id, cur = 'demo') { try { this.check(id, cur); return false; } catch { return true; } }

  // v = null removes the limit
  set(id, patch) {
    const r = this._rg(id), now = this.now();
    for (const [k, max] of [['loss', LOSS_MAX], ['mins', MINS_MAX]]) {
      if (!(k in patch)) continue;
      let v = patch[k];
      if (v !== null) {
        v = Math.floor(Number(v));
        if (!Number.isFinite(v) || v < 1 || v > max) throw new Error(k === 'loss' ? `Ліміт збитків: від 1 до ${max}` : `Ліміт часу: від 1 до ${max} хв`);
      }
      const cur = r.lim[k];
      const lowering = v !== null && (cur === null || v < cur);
      if (v === cur) { delete r.pend[k]; continue; }
      if (lowering) { r.lim[k] = v; delete r.pend[k]; }
      else r.pend[k] = { v, at: now + RAISE_DELAY_MS };    // raising or removing waits 24 h
    }
    this.wallet._save(id);
    return this.state(id);
  }

  pause(id, days) {
    days = Number(days);
    if (!PAUSE_DAYS.includes(days)) throw new Error('Пауза: 1, 7 або 30 днів');
    const r = this._rg(id);
    r.pause = Math.max(r.pause, this.now() + days * DAY_MS);   // a pause can only be extended
    this.wallet._save(id);
    return this.state(id);
  }

  brief(id, cur = 'demo') {
    const s = this.state(id, cur);
    return { pause: s.pause ? s.pauseText : '', limited: this.blocked(id, cur) && !s.pause };
  }
}

module.exports = { ResponsibleGaming, RAISE_DELAY_MS, PAUSE_DAYS };
