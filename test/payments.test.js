'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { Payments } = require('../server/payments');

function setup(over = {}) {
  const wallet = new Wallet(null);
  const calls = [];
  const logs = [];
  const api = async (method, body) => {
    calls.push([method, body]);
    if (over.apiFail === method) throw new Error('boom');
    return method === 'createInvoiceLink' ? 'https://t.me/$inv' : true;
  };
  const dep = [];
  const pay = new Payments({ wallet, api, secret: 's3cret', allowed: over.allowed || (() => true), log: (...a) => logs.push(a), onDeposit: (id, a) => dep.push([id, a]) });
  return { wallet, pay, calls, logs, dep };
}
const payloadOf = (calls) => calls.find((c) => c[0] === 'createInvoiceLink')[1].payload;
const sp = (payload, amount, charge) => ({ currency: 'XTR', total_amount: amount, invoice_payload: payload, telegram_payment_charge_id: charge });

test('invoice: XTR, amount in whole stars, signed payload; bad input is rejected', async () => {
  const { pay, calls } = setup();
  assert.equal(await pay.createInvoice('tg42', 10), 'https://t.me/$inv');
  const body = calls[0][1];
  assert.equal(body.currency, 'XTR');
  assert.deepEqual(body.prices, [{ label: '⭐', amount: 10 }]);
  assert.ok(body.payload.length <= 128);
  await assert.rejects(pay.createInvoice('tg42', 0), /Сума/);
  await assert.rejects(pay.createInvoice('tg42', 101), /Сума/);
  await assert.rejects(pay.createInvoice('tg42', 1.5), /Сума/);
  await assert.rejects(pay.createInvoice('dev1', 5), /Telegram/);
  const closed = setup({ allowed: () => false });
  await assert.rejects(closed.pay.createInvoice('tg42', 5), /тестуванні/);
});

test('pre-checkout accepts only our own invoice for the right user and amount', async () => {
  const { pay, calls } = setup();
  await pay.createInvoice('tg42', 10);
  const payload = payloadOf(calls);
  const q = { id: 'q1', from: { id: 42 }, currency: 'XTR', total_amount: 10, invoice_payload: payload };
  assert.equal(pay.preCheckout(q).ok, true);
  assert.equal(pay.preCheckout({ ...q, from: { id: 43 } }).ok, false);
  assert.equal(pay.preCheckout({ ...q, total_amount: 1 }).ok, false);
  assert.equal(pay.preCheckout({ ...q, currency: 'USD' }).ok, false);
  assert.equal(pay.preCheckout({ ...q, invoice_payload: payload.slice(0, -1) + (payload.endsWith('0') ? '1' : '0') }).ok, false);   // forged signature
  assert.equal(pay.preCheckout({ ...q, invoice_payload: 'x' }).ok, false);
  const old = setup();
  old.pay.now = () => 0;
  await old.pay.createInvoice('tg42', 10);
  old.pay.now = () => 2 * 60 * 60 * 1000;
  assert.match(old.pay.preCheckout({ ...q, invoice_payload: payloadOf(old.calls) }).error, /прострочено/);
});

test('successful payment credits ⭐ once; a repeated update changes nothing', async () => {
  const { pay, calls, wallet, dep } = setup();
  await pay.createInvoice('tg42', 10);
  const payload = payloadOf(calls);
  assert.deepEqual(pay.paid({ id: 42 }, sp(payload, 10, 'ch1')), { id: 'tg42', amount: 10 });
  assert.equal(wallet.stars.balance('tg42'), 10);
  assert.equal(wallet.balance('tg42'), 1000);            // demo chips untouched
  assert.deepEqual(pay.paid({ id: 42 }, sp(payload, 10, 'ch1')), { dup: true });
  assert.equal(wallet.stars.balance('tg42'), 10);
  assert.deepEqual(dep, [['tg42', 10]]);
  assert.equal(pay.list().total, 10);
});

test('a payment that does not match its payload is not credited', async () => {
  const { pay, calls, wallet } = setup();
  await pay.createInvoice('tg42', 10);
  const payload = payloadOf(calls);
  assert.equal(pay.paid({ id: 43 }, sp(payload, 10, 'a')).ignored, true);
  assert.equal(pay.paid({ id: 42 }, sp(payload, 99, 'b')).ignored, true);
  assert.equal(pay.paid({ id: 42 }, sp('junk', 10, 'c')).ignored, true);
  assert.equal(wallet.stars.balance('tg42'), 0);
  assert.throws(() => pay.paid({ id: 42 }, sp(payload, 10, '')), /charge/);
});

test('payment is still credited if the test mode closed after the invoice was paid', async () => {
  let open = true;
  const { pay, calls, wallet } = setup({ allowed: () => open });
  await pay.createInvoice('tg42', 5);
  open = false;
  pay.paid({ id: 42 }, sp(payloadOf(calls), 5, 'late'));
  assert.equal(wallet.stars.balance('tg42'), 5);
});

test('refund takes the ⭐ back, asks Telegram, and cannot be done twice', async () => {
  const { pay, calls, wallet, logs } = setup();
  await pay.createInvoice('tg42', 10);
  pay.paid({ id: 42 }, sp(payloadOf(calls), 10, 'ch1'));
  wallet.stars.take('tg42', 4, 'solo_bet');
  await assert.rejects(pay.refund('adm', 'ch1'), /менше/);       // already spent
  assert.equal(wallet.stars.balance('tg42'), 6);
  wallet.stars.give('tg42', 4, 'solo_win');
  assert.deepEqual(await pay.refund('adm', 'ch1'), { id: 'tg42', amount: 10 });
  assert.equal(wallet.stars.balance('tg42'), 0);
  const r = calls.find((c) => c[0] === 'refundStarPayment')[1];
  assert.deepEqual(r, { user_id: 42, telegram_payment_charge_id: 'ch1' });
  assert.equal(logs[0][1], 'refund');
  await assert.rejects(pay.refund('adm', 'ch1'), /повернено/);
  await assert.rejects(pay.refund('adm', 'nope'), /не знайдено/);
  assert.equal(pay.list().items[0].status, 'refunded');
  assert.equal(pay.list().total, 0);
});

test('if Telegram refuses the refund the ⭐ are given back', async () => {
  const s = setup({ apiFail: 'refundStarPayment' });
  await s.pay.createInvoice('tg42', 10);
  s.pay.paid({ id: 42 }, sp(payloadOf(s.calls), 10, 'ch1'));
  await assert.rejects(s.pay.refund('adm', 'ch1'), /Telegram не повернув/);
  assert.equal(s.wallet.stars.balance('tg42'), 10);
  assert.equal(s.pay.list().items[0].status, 'paid');
});
