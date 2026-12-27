// Telegram Stars deposits (currency XTR). The flow:
//   1. the Mini App asks for an invoice link (createInvoice) → Telegram shows its payment sheet;
//   2. Telegram sends `pre_checkout_query` (we must answer within 10 s) → preCheckout;
//   3. Telegram sends `successful_payment` → paid: ⭐ are credited exactly once (charge id is the key).
// The invoice payload is signed (HMAC) and carries the user and the amount, so nothing has to be remembered
// between the invoice and the payment and a redeploy in the middle cannot lose a payment.
// Payment records live on the user (u.pay), i.e. in the same row and the same DB commit as the balance.
'use strict';

const crypto = require('crypto');

const MIN_DEPOSIT = 1;
const MAX_DEPOSIT = 100;          // test mode: small amounts only
const INVOICE_TTL_MS = 60 * 60 * 1000;

class Payments {
  // api(method, body) → result, throws on a Telegram error
  constructor({ wallet, api, secret, now = Date.now, allowed = () => true, onDeposit = null, log = null }) {
    if (!secret) throw new Error('payments secret is required');
    this.wallet = wallet;
    this.api = api;
    this.secret = secret;
    this.now = now;
    this.allowed = allowed;        // (userId) → may this user deposit now (test mode: admins only)
    this.onDeposit = onDeposit;    // (userId, amount) → push the new balance to the player
    this.log = log;                // (adminId, action, targetId, details)
  }

  _sig(tgId, amount, ts36) {
    return crypto.createHmac('sha256', this.secret).update(`dep|${tgId}|${amount}|${ts36}`).digest('hex').slice(0, 20);
  }

  _payload(tgId, amount) {
    const ts36 = this.now().toString(36);
    return `d1.${tgId}.${amount}.${ts36}.${this._sig(tgId, amount, ts36)}`;
  }

  // → { tgId, amount, ts } or null when the payload is forged or malformed
  _parse(payload) {
    const m = /^d1\.(\d{1,15})\.(\d{1,4})\.([0-9a-z]{1,12})\.([0-9a-f]{20})$/.exec(String(payload || ''));
    if (!m) return null;
    const [, tgId, amount, ts36, sig] = m;
    const want = this._sig(tgId, Number(amount), ts36);
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    return { tgId, amount: Number(amount), ts: parseInt(ts36, 36) };
  }

  _check(userId, amount) {
    if (!/^tg\d+$/.test(userId)) throw new Error('Поповнення працює лише з акаунта Telegram');
    if (!this.allowed(userId)) throw new Error('Поповнення ⭐ поки що в тестуванні');
    if (this.wallet.stars.blocked?.(userId)) throw new Error('Ви на паузі в ліміті відповідальної гри');
    if (!Number.isInteger(amount) || amount < MIN_DEPOSIT || amount > MAX_DEPOSIT) throw new Error(`Сума від ${MIN_DEPOSIT} до ${MAX_DEPOSIT} ⭐`);
  }

  async createInvoice(userId, amount) {
    amount = Number(amount);
    this._check(userId, amount);
    return this.api('createInvoiceLink', {
      title: 'Поповнення ⭐',
      description: `${amount} ⭐ на ігровий рахунок (тестовий режим)`,
      payload: this._payload(userId.slice(2), amount),
      currency: 'XTR',
      prices: [{ label: '⭐', amount }],
    });
  }

  // q = Telegram's pre_checkout_query → { ok, error? }
  preCheckout(q) {
    const p = this._parse(q?.invoice_payload);
    if (!p) return { ok: false, error: 'Рахунок недійсний. Створіть новий.' };
    if (q.currency !== 'XTR' || q.total_amount !== p.amount) return { ok: false, error: 'Сума не збігається. Створіть новий рахунок.' };
    if (String(q.from?.id) !== p.tgId) return { ok: false, error: 'Рахунок належить іншому гравцеві.' };
    if (this.now() - p.ts > INVOICE_TTL_MS) return { ok: false, error: 'Рахунок прострочено. Створіть новий.' };
    try { this._check('tg' + p.tgId, p.amount); } catch (e) { return { ok: false, error: e.message }; }
    return { ok: true };
  }

  _find(charge) {
    for (const [id, u] of this.wallet.users) {
      const rec = u.pay?.find((r) => r.c === charge);
      if (rec) return { id, u, rec };
    }
    return null;
  }

  // sp = Telegram's successful_payment. Telegram has already taken the money, so this credits whatever
  // the signed payload says even if the test mode was closed in between. Safe to call again for the same charge.
  paid(from, sp) {
    const charge = String(sp?.telegram_payment_charge_id || '');
    if (!charge) throw new Error('payment without charge id');
    if (this._find(charge)) return { dup: true };
    const p = this._parse(sp.invoice_payload);
    if (!p || sp.currency !== 'XTR' || sp.total_amount !== p.amount || String(from?.id) !== p.tgId) {
      console.error('payments: unexpected payment, not credited', charge);
      return { ignored: true };
    }
    const id = 'tg' + p.tgId;
    const u = this.wallet.stars.get(id);
    (u.pay = u.pay || []).push({ c: charge, a: p.amount, ts: this.now(), s: 'paid' });
    this.wallet.stars.give(id, p.amount, 'stars_deposit');   // also marks the user dirty: record and balance commit together
    try { this.onDeposit?.(id, p.amount); } catch (e) { console.error('onDeposit failed', e.message); }
    return { id, amount: p.amount };
  }

  // a TON or USDT-on-TON transfer seen on-chain: credits ⭐ once per transaction hash (key = 'ton:<hash>' / 'usdt:<hash>')
  creditTon(id, key, stars, info) {
    if (this._find(key)) return { credited: false, why: 'вже враховано' };
    if (!/^tg\d+$/.test(id) || !this.wallet.users.has(id)) return { credited: false, why: 'гравця не знайдено' };
    const u = this.wallet.stars.get(id);
    (u.pay = u.pay || []).push({ c: key, a: stars, ts: this.now(), s: 'paid', ton: info.ton || 0, usdt: info.usdt || 0, usd: info.usd });
    this.wallet.stars.give(id, stars, 'ton_deposit');
    try { this.onDeposit?.(id, stars); } catch (e) { console.error('onDeposit failed', e.message); }
    return { credited: true, id, amount: stars };
  }

  async refund(adminId, charge) {
    if (/^(ton|usdt):/.test(String(charge))) throw new Error('Повернення TON/USDT робиться вручну з гаманця, тут лише для Stars');
    const f = this._find(String(charge));
    if (!f) throw new Error('Платіж не знайдено');
    if (f.rec.s !== 'paid') throw new Error('Цей платіж уже повернено');
    if (this.wallet.stars.balance(f.id) < f.rec.a) throw new Error('У гравця вже менше ⭐, ніж у платежі — повернення неможливе');
    const taken = this.wallet.stars.take(f.id, f.rec.a, 'stars_refund');   // reserve first, so it cannot be spent while we wait for Telegram
    if (taken !== f.rec.a) { if (taken) this.wallet.stars.give(f.id, taken, 'stars_refund_undo'); throw new Error('Не вдалося списати ⭐'); }
    try {
      await this.api('refundStarPayment', { user_id: Number(f.id.slice(2)), telegram_payment_charge_id: f.rec.c });
    } catch (e) {
      this.wallet.stars.give(f.id, taken, 'stars_refund_undo');
      throw new Error('Telegram не повернув платіж: ' + e.message);
    }
    f.rec.s = 'refunded';
    f.rec.rts = this.now();
    this.wallet._save(f.id);
    this.log?.(adminId, 'refund', f.id, { amount: f.rec.a, charge: f.rec.c });
    return { id: f.id, amount: f.rec.a };
  }

  list(limit = 100) {
    const out = [];
    for (const [id, u] of this.wallet.users) for (const r of u.pay || []) out.push({ id, name: u.name || id, charge: r.c, amount: r.a, ts: r.ts, status: r.s, ton: r.ton || 0, usdt: r.usdt || 0 });
    out.sort((a, b) => b.ts - a.ts);
    return { items: out.slice(0, limit), total: out.filter((x) => x.status === 'paid').reduce((s, x) => s + x.amount, 0) };
  }
}

module.exports = { Payments, MIN_DEPOSIT, MAX_DEPOSIT };
