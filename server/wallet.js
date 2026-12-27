// Play-money wallet. Stored in a JSON file — fine for a prototype,
// replace with Postgres before anything real.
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
  constructor(file) {
    this.file = file;
    this.users = new Map();
    this._timer = null;
    if (file && fs.existsSync(file)) {
      try {
        for (const [id, u] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) this.users.set(id, u);
      } catch (e) {
        console.error('wallet load failed', e.message);
      }
    }
  }

  get(id) {
    if (!this.users.has(id)) {
      this.users.set(id, { balance: START_BALANCE, lastBonus: 0, created: Date.now() });
      this._save();
    }
    return this.users.get(id);
  }

  balance(id) {
    return this.get(id).balance;
  }

  take(id, amount) {
    const u = this.get(id);
    const n = Math.min(amount, u.balance);
    u.balance -= n;
    this._save();
    return n;
  }

  give(id, amount) {
    this.get(id).balance += amount;
    this._save();
  }

  // look & feel (theme, table felt, card back/face): ids only, validated loosely, the client ignores unknown ones
  setPrefs(id, prefs) {
    const clean = {};
    for (const k of PREF_KEYS) {
      const v = prefs && prefs[k];
      if (typeof v === 'string' && /^[a-z0-9-]{1,20}$/.test(v)) clean[k] = v;
    }
    this.get(id).prefs = clean;
    this._save();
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
    this._save();
    if (this.onHand) { try { this.onHand(id, entry); } catch (e) { console.error('onHand failed', e.message); } } // tasks, referrals, LIVE
  }

  setName(id, name) {
    const u = this.get(id);
    if (name && u.name !== name) { u.name = String(name).slice(0, 32); this._save(); }
  }

  // Telegram profile picture (https URL from the signed initData); cleared when the player hides it
  setPhoto(id, url) {
    const u = this.get(id);
    if ((u.photo || null) === (url || null)) return;
    if (url) u.photo = url; else delete u.photo;
    this._save();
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
    this._save();
    return true;
  }

  _save() {
    if (!this.file || this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.users)));
    }, 500);
  }
}

module.exports = { Wallet, START_BALANCE };
