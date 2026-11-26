// Play-money wallet. Stored in a JSON file — fine for a prototype,
// replace with Postgres before anything real.
'use strict';
const fs = require('fs');
const path = require('path');

const START_BALANCE = 1000;
const BONUS_AMOUNT = 500;
const BONUS_BELOW = 100;            // bonus only when nearly broke
const BONUS_COOLDOWN_MS = 4 * 60 * 60 * 1000;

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
      this.users.set(id, { balance: START_BALANCE, lastBonus: 0 });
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
