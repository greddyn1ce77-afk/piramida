// TON deposits: players send TON to ONE receiving address with a comment "PIR-<telegram id>"; we poll the
// TON Center indexer for incoming transfers and credit ⭐ at the exchange rate of that moment.
//   ⭐ = TON × (TON price in USD) ÷ (USD value of one ⭐).   Each transaction hash is credited exactly once.
// Nothing here holds keys: it only reads the chain (the receiving address is configured in TON_ADDRESS).
'use strict';

const RATE_TTL_MS = 60 * 1000;
const RATE_MAX_AGE_MS = 10 * 60 * 1000;   // never credit at a rate older than this
const COMMENT_RE = /^\s*PIR-(\d{1,15})\s*$/i;
// USDT on TON (a jetton with 6 decimals): the master contract, in the form the indexer returns and in the form people know
const USDT_MASTER = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const USDT_MASTER_RAW = '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE';
const USDT_DECIMALS = 6;

class TonDeposits {
  constructor({ payments, address, apiKey = '', starUsd = 0.02, minTon = 0.1, minUsdt = 0.1, fetchFn = fetch, now = Date.now, base = 'https://toncenter.com' }) {
    this.payments = payments;
    this.address = address;
    this.apiKey = apiKey;
    this.starUsd = starUsd;        // what one ⭐ costs the player, in USD
    this.minTon = minTon;
    this.minUsdt = minUsdt;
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

  starsFor(ton, usd) { return Math.floor((ton * usd) / this.starUsd + 1e-9); }   // 1e-9: 0.3 / 0.02 must be 15, not 14.999…

  // what the player sees before paying
  info(tgId) {
    return {
      address: this.address, comment: `PIR-${tgId}`, minTon: this.minTon, minUsdt: this.minUsdt, usdtMaster: USDT_MASTER, starsPerUsdt: Math.floor(1 / this.starUsd + 1e-9),
      starsPerTon: this.rate ? Math.floor(this.rate.usd / this.starUsd) : null,
    };
  }

  async scan() {
    if (!this.enabled) return { credited: 0 };
    const a = await this._scanTon();
    const b = await this._scanUsdt();
    this.lastScan = this.now();
    return { credited: a + b };
  }

  // USDT: jetton transfers to our address; the comment travels in the forward payload
  async _scanUsdt() {
    let credited = 0;
    try {
      const j = await this._json(`${this.base}/api/v3/jetton/transfers?owner_address=${encodeURIComponent(this.address)}&jetton_master=${USDT_MASTER}&direction=in&limit=100&sort=desc`);
      for (const t of (j.jetton_transfers || []).slice().reverse()) {
        if (t.transaction_aborted || String(t.jetton_master).toUpperCase() !== USDT_MASTER_RAW) continue;
        const key = 'usdt:' + t.transaction_hash;
        if (this.payments._find(key)) continue;
        const amount = Number(t.amount) / 10 ** USDT_DECIMALS;
        if (!(amount > 0)) continue;
        const comment = String(t.decoded_forward_payload?.comment || '');
        const who = COMMENT_RE.exec(comment);
        const note = (why) => this._unmatched({ hash: t.transaction_hash, ton: 0, usdt: amount, comment: comment.slice(0, 40), why, ts: (t.transaction_now || 0) * 1000 });
        if (!who) { note('немає коментаря PIR-…'); continue; }
        if (amount < this.minUsdt) { note(`менше ${this.minUsdt} USDT`); continue; }
        const stars = this.starsFor(amount, 1);   // 1 USDT = $1
        if (stars < 1) { note('сума замала'); continue; }
        const r = this.payments.creditTon('tg' + who[1], key, stars, { ton: 0, usdt: amount, usd: 1 });
        if (r.credited) credited++; else note(r.why);
      }
      this.lastErrorUsdt = '';
    } catch (e) {
      this.lastErrorUsdt = e.message;
    }
    return credited;
  }

  async _scanTon() {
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
    return credited;
  }

  _unmatched(x) {
    if (x.ts && this.now() - x.ts > 30 * 24 * 3600 * 1000) return;   // old history of a reused address is not worth showing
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
      enabled: this.enabled, address: this.address, lastScan: this.lastScan, lastError: this.lastError || this.lastErrorUsdt || '',
      tonUsd: this.rate?.usd || null, starUsd: this.starUsd, minTon: this.minTon, minUsdt: this.minUsdt, unmatched: this.unmatched.slice(0, 10),
    };
  }
}

module.exports = { TonDeposits };
