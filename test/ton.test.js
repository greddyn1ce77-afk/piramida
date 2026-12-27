'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { Payments } = require('../server/payments');
const { TonDeposits } = require('../server/ton');

const tx = (hash, nanoTon, comment, over = {}) => ({
  hash, now: Math.floor(Date.now() / 1000),
  description: { aborted: false },
  in_msg: { source: '0:abc', destination: '0:me', value: String(nanoTon), bounced: false, message_content: { decoded: { type: 'text_comment', comment } } },
  ...over,
});

function setup(txs, over = {}) {
  const { price = 4, fail = false, priceFail = false } = over;
  const wallet = new Wallet(null);
  wallet.get('tg42');
  const dep = [];
  const payments = new Payments({ wallet, api: async () => true, secret: 's', onDeposit: (id, a) => dep.push([id, a]) });
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes('/jetton/transfers')) return { ok: true, json: async () => ({ jetton_transfers: over.jettons || [] }) };
    if (url.includes('toncenter')) {
      if (fail) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, json: async () => ({ transactions: txs }) };
    }
    if (priceFail) return { ok: false, status: 500, json: async () => ({}) };
    if (url.includes('coingecko') && !over.cgFail) return { ok: true, json: async () => ({ 'the-open-network': { usd: price } }) };
    if (url.includes('binance')) return { ok: true, json: async () => ({ price: String(price) }) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  const ton = new TonDeposits({ payments, address: 'UQme', starUsd: 0.02, minTon: 0.1, fetchFn });
  return { wallet, payments, ton, dep, calls };
}

test('a transfer with the right comment is credited at the exchange rate, once', async () => {
  const { ton, wallet, dep } = setup([tx('h1', 2.5e9, 'PIR-42')]);   // 2.5 TON × $4 ÷ $0.02 = 500 ⭐
  assert.deepEqual(await ton.scan(), { credited: 1 });
  assert.equal(wallet.stars.balance('tg42'), 500);
  assert.equal(wallet.balance('tg42'), 1000);
  assert.deepEqual(dep, [['tg42', 500]]);
  assert.deepEqual(await ton.scan(), { credited: 0 });       // the same hash again
  assert.equal(wallet.stars.balance('tg42'), 500);
  const rec = wallet.get('tg42').pay[0];
  assert.equal(rec.c, 'ton:h1');
  assert.equal(rec.ton, 2.5);
});

test('comment parsing is strict; unknown users, tiny and failed transfers are not credited', async () => {
  const { ton, wallet } = setup([
    tx('a', 1e9, ''),                                  // no comment
    tx('b', 1e9, 'hello'),                             // wrong comment
    tx('c', 1e9, 'PIR-999'),                           // no such player
    tx('d', 0.01e9, 'PIR-42'),                         // below the minimum
    tx('e', 1e9, 'PIR-42', { description: { aborted: true } }),
    tx('f', 1e9, 'PIR-42', { in_msg: { source: '0:abc', value: '1000000000', bounced: true, message_content: { decoded: { comment: 'PIR-42' } } } }),
    tx('g', 1e9, 'PIR-42', { in_msg: { source: null, value: '1000000000', message_content: { decoded: { comment: 'PIR-42' } } } }),   // external message
    tx('h', 1e9, ' pir-42 '),                          // case and spaces are fine → 200 ⭐
  ]);
  assert.deepEqual(await ton.scan(), { credited: 1 });
  assert.equal(wallet.stars.balance('tg42'), 200);
  const why = ton.status().unmatched.map((u) => u.why);
  assert.ok(why.includes('немає коментаря PIR-…') && why.includes('гравця не знайдено') && why.some((w) => /менше/.test(w)));
});

test('rate falls back to the second source; no rate at all means nothing is credited', async () => {
  const a = setup([tx('h1', 1e9, 'PIR-42')], { price: 5 });
  await a.ton.scan();
  assert.equal(a.wallet.stars.balance('tg42'), 250);
  const b = setup([tx('h1', 1e9, 'PIR-42')], { priceFail: true });
  await b.ton.scan();
  assert.equal(b.wallet.stars.balance('tg42'), 0);
  assert.equal(b.ton.status().unmatched[0].why, 'немає курсу');
  b.ton.rate = null;
  const c = setup([tx('h1', 1e9, 'PIR-42')], { price: 5000 });   // absurd price is rejected
  await c.ton.scan();
  assert.equal(c.wallet.stars.balance('tg42'), 0);
});

test('an indexer outage is reported, not thrown, and nothing is credited', async () => {
  const { ton, wallet } = setup([tx('h1', 1e9, 'PIR-42')], { fail: true });
  assert.deepEqual(await ton.scan(), { credited: 0 });
  assert.match(ton.status().lastError, /500/);
  assert.equal(wallet.stars.balance('tg42'), 0);
});

test('disabled without an address; TON payments cannot be refunded through Telegram', async () => {
  const { payments } = setup([]);
  const off = new TonDeposits({ payments, address: '', fetchFn: async () => { throw new Error('no network'); } });
  assert.equal(off.enabled, false);
  assert.deepEqual(await off.scan(), { credited: 0 });
  await assert.rejects(payments.refund('adm', 'ton:abc'), /вручну/);
});

const USDT_RAW = '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE';
const jt = (hash, micro, comment, over = {}) => ({
  transaction_hash: hash, transaction_now: Math.floor(Date.now() / 1000), transaction_aborted: false, jetton_master: USDT_RAW, amount: String(micro),
  decoded_forward_payload: comment == null ? null : { type: 'text_comment', comment }, ...over,
});

test('USDT on TON: 1 USDT = $1, credited once; other tokens, tiny and uncommented transfers are not', async () => {
  const { ton, wallet, dep } = setup([], { jettons: [
    jt('u1', 300000, 'PIR-42'),                                      // 0.3 USDT ÷ $0.02 = 15 ⭐ (not 14)
    jt('u2', 5000000, null),                                         // no comment
    jt('u3', 5000000, 'PIR-42', { jetton_master: '0:' + '1'.repeat(64) }),   // some other token
    jt('u4', 5000000, 'PIR-42', { transaction_aborted: true }),
    jt('u5', 10000, 'PIR-42'),                                       // 0.01 USDT < minimum
    jt('u6', 2000000, 'PIR-999'),                                    // unknown player
  ] });
  assert.deepEqual(await ton.scan(), { credited: 1 });
  assert.equal(wallet.stars.balance('tg42'), 15);
  assert.deepEqual(dep, [['tg42', 15]]);
  const rec = wallet.get('tg42').pay[0];
  assert.equal(rec.c, 'usdt:u1');
  assert.equal(rec.usdt, 0.3);
  assert.deepEqual(await ton.scan(), { credited: 0 });             // idempotent
  assert.equal(wallet.stars.balance('tg42'), 15);
  assert.equal(ton.status().unmatched.filter((u) => u.usdt).length, 3);
});

test('USDT payments are not refundable through Telegram', async () => {
  const { payments } = setup([]);
  await assert.rejects(payments.refund('adm', 'usdt:abc'), /вручну/);
});
