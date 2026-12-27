// Play-money wallet. Everything stays in memory and the games use it synchronously.
// Persistence: a JSON file (backup, always written) plus, when a store is given, Postgres:
// changed users are upserted and every balance change goes to an append-only ledger.
// Writes are batched (write-behind); if the database is down the game keeps running and the
// batch is retried with backoff. Anything that changed a balance without going through
// take/give shows up as an 'adjust' ledger row, so the ledger always reconciles with balances.
'use strict';
const fs = require('fs');
const path = require('path');

const START_BALANCE = 1000;
const BONUS_AMOUNT = 500;
const BONUS_BELOW = 100;            // bonus only when nearly broke
const BONUS_COOLDOWN_MS = 4 * 60 * 60 * 1000;
const HISTORY_MAX = 50;
const PREF_KEYS = ['theme', 'felt', 'table', 'back', 'face'];

class Wallet {
  constructor(file, opts = {}) {
    this.file = file;
    this.users = new Map();
    this._timer = null;
    this.store = opts.store || null;
    this.flushMs = opts.flushMs || 500;
    this._persisted = new Map();    // id → { bal, sig } as last committed to the database
    this._queue = [];               // ledger rows waiting for the next commit
    this._dirty = new Set();        // ids to check at the next flush
    this._all = false;              // a legacy _save() without ids → check every user
    this._flushing = false;
    this._importing = false;
    this._fail = 0;
    this.dbError = null;
    this.lastCommit = 0;
    this.onMoney = null;
    this.stars = new StarsWallet(this);
    if (file && fs.existsSync(file)) {
      try {
        for (const [id, u] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) { u.balance = Math.floor(Number(u.balance) || 0); this.users.set(id, u); }
      } catch (e) {
        console.error('wallet load failed', e.message);
      }
    }
  }

  get(id) {
    if (!this.users.has(id)) {
      this.users.set(id, { balance: START_BALANCE, lastBonus: 0, created: Date.now() });
      this._save(id);
    }
    return this.users.get(id);
  }

  balance(id) {
    return this.get(id).balance;
  }

  // chips are whole numbers: payouts round down to a whole chip
  take(id, amount, reason = 'game') {
    const u = this.get(id);
    const n = Math.min(Math.floor(amount), Math.floor(u.balance));
    if (!(n > 0)) return 0;
    u.balance -= n;
    this._entry(id, -n, u.balance, reason);
    this._save(id);
    return n;
  }

  give(id, amount, reason = 'game') {
    const u = this.get(id);
    amount = Math.floor(amount);
    if (!(amount > 0)) return;
    u.balance += amount;
    this._entry(id, amount, u.balance, reason);
    this._save(id);
  }

  // look & feel (theme, table felt, card back/face): ids only, validated loosely, the client ignores unknown ones
  setPrefs(id, prefs) {
    const clean = {};
    for (const k of PREF_KEYS) {
      const v = prefs && prefs[k];
      if (typeof v === 'string' && /^[a-z0-9-]{1,20}$/.test(v)) clean[k] = v;
    }
    this.get(id).prefs = clean;
    this._save(id);
    return clean;
  }

  prefs(id) {
    return this.get(id).prefs || null;
  }

  // finished hands: last HISTORY_MAX entries + running totals for the profile
  recordHand(id, entry) {
    const u = this.get(id);
    u.history = u.history || [];
    u.history.unshift(entry);
    if (u.history.length > HISTORY_MAX) u.history.length = HISTORY_MAX;
    const st = (u.stats = u.stats || { hands: 0, wins: 0, best: 0 });
    st.hands++;
    if (entry.delta > 0) st.wins++;
    if (entry.delta > st.best) st.best = entry.delta;
    u.turn = (u.turn || 0) + Math.max(0, Number(entry.ante) || 0);   // wagered chips → XP (see rank.js)
    this._save(id);
    if (this.onHand) { try { this.onHand(id, entry); } catch (e) { console.error('onHand failed', e.message); } } // tasks, referrals, LIVE
  }

  setName(id, name) {
    const u = this.get(id);
    if (name && u.name !== name) { u.name = String(name).slice(0, 32); this._save(id); }
  }

  // Telegram profile picture (https URL from the signed initData); cleared when the player hides it
  setPhoto(id, url) {
    const u = this.get(id);
    if ((u.photo || null) === (url || null)) return;
    if (url) u.photo = url; else delete u.photo;
    this._save(id);
  }

  history(id) {
    return this.get(id).history || [];
  }

  stats(id) {
    return this.get(id).stats || { hands: 0, wins: 0, best: 0 };
  }

  bonusStatus(id, now = Date.now()) {
    const u = this.get(id);
    const waitMs = Math.max(0, u.lastBonus + BONUS_COOLDOWN_MS - now);
    return { available: u.balance < BONUS_BELOW && waitMs === 0, waitMs, amount: BONUS_AMOUNT, below: BONUS_BELOW };
  }

  claimBonus(id, now = Date.now()) {
    if (!this.bonusStatus(id, now).available) return false;
    const u = this.get(id);
    u.balance += BONUS_AMOUNT;
    u.lastBonus = now;
    this._entry(id, BONUS_AMOUNT, u.balance, 'bonus');
    this._save(id);
    return true;
  }

  // ---------- persistence ----------

  // cur 'stars': the ⭐ balance is kept in the same user record and in the same ledger, under the id "<id>#star"
  _entry(id, delta, after, reason, cur = 'demo') {
    if (!delta) return;
    if (this.onMoney) { try { this.onMoney(id, delta, reason, cur); } catch (e) { console.error('onMoney failed', e.message); } }
    if (this.store) this._queue.push({ ts: Date.now(), id: cur === 'stars' ? `${id}#star` : id, delta, after, reason });
  }

  // ids = the users that changed; without ids every user is checked (rare callers that touch several users)
  _save(...ids) {
    if (this.store) {
      if (ids.length) for (const id of ids) this._dirty.add(id); else this._all = true;
      this._schedule(this.flushMs);
    }
    if (!this.file || this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this._writeFile();
    }, 500);
  }

  _writeFile() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.users)));
    } catch (e) { console.error('wallet file write failed', e.message); }
  }

  _schedule(ms) {
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => { this._flushTimer = null; this.flush().catch(() => {}); }, ms);
    this._flushTimer.unref?.();
  }

  static _split(u) {
    const { balance, ...rest } = u;
    return { bal: Number(balance) || 0, data: rest };
  }

  // Load from the store. Database wins when it has users; an empty database is seeded from the JSON file.
  async init() {
    if (!this.store) return;
    await this.store.init();
    const rows = await this.store.loadUsers();
    if (rows.length) {
      this.users.clear();
      this._persisted.clear();
      for (const r of rows) {
        const u = { ...r.data, balance: Math.floor(Number(r.balance)) };
        this.users.set(r.id, u);
        this._persisted.set(r.id, { bal: u.balance, sig: JSON.stringify(Wallet._split(u).data) });
      }
      console.log(`wallet: ${rows.length} users loaded from Postgres`);
    } else {
      this._importing = this.users.size > 0;
      this._all = true;
      console.log(`wallet: Postgres is empty, importing ${this.users.size} users from the JSON file`);
    }
    await this.flush();
  }

  // One batch: upsert changed users + append ledger rows in a single transaction.
  flush() {
    if (!this.store) return Promise.resolve();
    if (this._flushP) return this._flushP;
    this._flushP = this._flush().finally(() => { this._flushP = null; });
    return this._flushP;
  }

  async _flush() {
    this._flushing = true;
    let rows = [], ledger = [], marks = [], synth = [];
    try {
      const ids = this._all ? [...this.users.keys()] : [...this._dirty];
      this._all = false;
      this._dirty = new Set();
      ledger = this._queue.splice(0);
      const sums = new Map();
      for (const l of ledger) sums.set(l.id, (sums.get(l.id) || 0) + l.delta);
      const now = Date.now();
      for (const id of ids) {
        const u = this.users.get(id);
        if (!u) continue;
        const { bal, data } = Wallet._split(u);
        const sig = JSON.stringify(data);
        const prev = this._persisted.get(id);
        // expected balance from the ledger; any gap means a balance changed outside take/give
        const expected = (prev ? prev.bal : 0) + (sums.get(id) || 0);
        const gap = bal - expected;
        if (Math.abs(gap) > 1e-9) synth.push({ ts: now, id, delta: gap, after: (prev ? prev.bal : 0) + gap, reason: prev ? 'adjust' : this._importing ? 'import' : 'open' });
        if (prev && prev.bal === bal && prev.sig === sig) continue;
        rows.push({ id, balance: bal, data });
        marks.push([id, { bal, sig }]);
      }
      const batch = synth.concat(ledger);   // opening/adjust rows come first, so balance_after chains in order
      if (rows.length || batch.length) {
        await this.store.commit(rows, batch);
        for (const [id, m] of marks) this._persisted.set(id, m);
        this._importing = false;
        this.lastCommit = Date.now();
      }
      this._fail = 0;
      this.dbError = null;
    } catch (e) {
      // keep everything for the retry: the ledger rows go back to the front, the users are re-checked
      this._queue.unshift(...ledger);   // the synthetic rows are recomputed on the retry
      for (const r of rows) this._dirty.add(r.id);
      this._all = true;
      this._fail++;
      this.dbError = e.message;
      console.error(`wallet: database write failed (${this._fail}): ${e.message}`);
      this._flushing = false;
      this._schedule(Math.min(30000, this.flushMs * 2 ** this._fail));
      return;
    }
    this._flushing = false;
    if (this._queue.length || this._dirty.size || this._all) this._schedule(this.flushMs);
  }

  dbStatus() {
    return { on: !!this.store, ok: !this.dbError, error: this.dbError, queued: this._queue.length, lastCommit: this.lastCommit };
  }

  // shutdown: write the file and push whatever is left to the database
  async close() {
    clearTimeout(this._timer); this._timer = null;
    this._writeFile();
    if (this.store) {
      for (let i = 0; i < 3; i++) { this._all = true; await this.flush(); if (!this.dbError) break; }
    }
  }
}

// The ⭐ balance (Telegram Stars, 1 ⭐ = 1 chip). Same API as Wallet for the games, but it only touches u.stars, keeps its own
// statistics and never fires the demo hooks (tasks, league, XP, referrals): real value is not handed out for free.
class StarsWallet {
  constructor(parent) { this.p = parent; this.cur = 'stars'; this.guard = null; this.blocked = null; }
  get users() { return this.p.users; }
  get(id) { const u = this.p.get(id); if (typeof u.stars !== 'number') u.stars = 0; return u; }
  balance(id) { return Math.floor(this.get(id).stars); }
  take(id, amount, reason = 'game') {
    const u = this.get(id);
    const n = Math.min(Math.floor(amount), Math.floor(u.stars));
    if (!(n > 0)) return 0;
    u.stars -= n;
    this.p._entry(id, -n, u.stars, reason, 'stars');
    this.p._save(id);
    return n;
  }
  give(id, amount, reason = 'game') {
    const u = this.get(id);
    amount = Math.floor(amount);
    if (!(amount > 0)) return;
    u.stars += amount;
    this.p._entry(id, amount, u.stars, reason, 'stars');
    this.p._save(id);
  }
  recordHand(id, entry) {
    const u = this.get(id);
    const st = (u.sst = u.sst || { hands: 0, wins: 0, net: 0 });
    st.hands++;
    if (entry.delta > 0) st.wins++;
    st.net += entry.delta;
    this.p._save(id);
    if (this.p.onStarsHand) { try { this.p.onStarsHand(id, entry); } catch (e) { console.error('onStarsHand failed', e.message); } }
  }
  _save(...ids) { this.p._save(...ids); }
}

module.exports = { Wallet, StarsWallet, START_BALANCE };
