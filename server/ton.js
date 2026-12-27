// TON deposits: players send TON to ONE receiving address with a comment "PIR-<telegram id>"; we poll the
// TON Center indexer for incoming transfers and credit ⭐ at the exchange rate of that moment.
//   ⭐ = TON × (TON price in USD) ÷ (USD value of one ⭐).   Each transaction hash is credited exactly once.
// Nothing here holds keys: it only reads the chain (the receiving address is configured in TON_ADDRESS).
'use strict';

const RATE_TTL_MS = 60 * 1000;
const RATE_MAX_AGE_MS = 10 * 60 * 1000;   // never credit at a rate older than this
const COMMENT_RE = /^\s*PIR-(\d{1,15})\s*$/i;

class TonDeposits {
  constructor({ payments, address, apiKey = '', starUsd = 0.02, minTon = 0.1, fetchFn = fetch, now = Date.now, base = 'https://toncenter.com' }) {
    this.payments = payments;
    this.address = address;
    this.apiKey = apiKey;
    this.starUsd = starUsd;        // what one ⭐ costs the player, in USD
    this.minTon = minTon;
    this.fetch = fetchFn;
    this.now = now;
    this.base = base;
    this.rate = null;              // { usd, ts }
    this.lastScan = 0;
    this.lastError = '';
    this.unmatched = [];           // recent transfers we could not credit (no/unknown comment, below the minimum, no rate)
    this.timer = null;
  }

  get enabled() { return !!this.address; }

  async _json(url) {
    const r = await this.fetch(url, { headers: this.apiKey ? { 'X-API-Key': this.apiKey } : {}, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  // TON price in USD from an exchange; a second source is the fallback
  async tonUsd() {
    if (this.rate && this.now() - this.rate.ts < RATE_TTL_MS) return this.rate.usd;
    // Binance refuses some server regions (US), so it is only the fallback
    const sources = [
      async () => Number((await this._json('https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd'))['the-open-network']?.usd),
      async () => Number((await this._json('https://api.binance.com/api/v3/ticker/price?symbol=TONUSDT')).price),
    ];
    for (const get of sources) {
      try {
        const usd = await get();
        if (usd > 0.05 && usd < 1000) { this.rate = { usd, ts: this.now() }; return usd; }
      } catch { /* try the next source */ }
    }
    if (this.rate && this.now() - this.rate.ts < RATE_MAX_AGE_MS) return this.rate.usd;
    throw new Error('Курс TON недоступний');
  }

  starsFor(ton, usd) { return Math.floor((ton * usd) / this.starUsd); }

  // what the player sees before paying
  info(tgId) {
    return {
      address: this.address, comment: `PIR-${tgId}`, minTon: this.minTon,
      starsPerTon: this.rate ? Math.floor(this.rate.usd / this.starUsd) : null,
    };
  }

  async scan() {
    if (!this.enabled) return { credited: 0 };
    let credited = 0;
    try {
      const j = await this._json(`${this.base}/api/v3/transactions?account=${encodeURIComponent(this.address)}&limit=100&sort=desc`);
      let usd = null;
      for (const tx of (j.transactions || []).slice().reverse()) {   // oldest first
        const m = tx.in_msg;
        if (!m || !m.source || tx.description?.aborted || m.bounced) continue;   // not an incoming transfer
        const nano = Number(m.value || 0);
        if (!(nano > 0)) continue;
        const key = 'ton:' + tx.hash;
        if (this.payments._find(key)) continue;
        const comment = String(m.message_content?.decoded?.comment || '');
        const who = COMMENT_RE.exec(comment);
        const ton = nano / 1e9;
        const note = (why) => this._unmatched({ hash: tx.hash, ton, comment: comment.slice(0, 40), why, ts: (tx.now || 0) * 1000 });
        if (!who) { note('немає коментаря PIR-…'); continue; }
        if (ton < this.minTon) { note(`менше ${this.minTon} TON`); continue; }
        if (!usd) { try { usd = await this.tonUsd(); } catch (e) { note('немає курсу'); continue; } }
        const stars = this.starsFor(ton, usd);
        if (stars < 1) { note('сума замала'); continue; }
        const r = this.payments.creditTon('tg' + who[1], key, stars, { ton, usd, nano: m.value });
        if (r.credited) credited++; else note(r.why);
      }
      this.lastError = '';
    } catch (e) {
      this.lastError = e.message;
    }
    this.lastScan = this.now();
    return { credited };
  }

  _unmatched(x) {
    if (this.unmatched.some((u) => u.hash === x.hash)) return;
    this.unmatched.unshift(x);
    if (this.unmatched.length > 30) this.unmatched.length = 30;
  }

  start(everyMs = 30000) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => this.scan().catch(() => {}), everyMs);
    this.timer.unref?.();
    this.scan().catch(() => {});
  }

  status() {
    return {
      enabled: this.enabled, address: this.address, lastScan: this.lastScan, lastError: this.lastError,
      tonUsd: this.rate?.usd || null, starUsd: this.starUsd, minTon: this.minTon, unmatched: this.unmatched.slice(0, 10),
    };
  }
}

module.exports = { TonDeposits };
