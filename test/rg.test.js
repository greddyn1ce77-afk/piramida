'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../server/wallet');
const { Meta } = require('../server/meta');
const { Admin } = require('../server/admin');
const { ResponsibleGaming } = require('../server/rg');

const T0 = Date.parse('2026-12-10T09:00:00Z');
const H = 3600 * 1000;
function setup() {
  const clock = { t: T0 };
  const wallet = new Wallet(null);
  const rg = new ResponsibleGaming(wallet, () => clock.t);
  wallet.guard = (id) => rg.check(id);
  wallet.blocked = (id) => rg.blocked(id);
  return { clock, wallet, rg };
}

test('chips are whole numbers: payouts and stakes round down', () => {
  const { wallet } = setup();
  wallet.get('a');
  const b = wallet.balance('a');
  wallet.give('a', 10.9, 'solo_win');
  assert.equal(wallet.balance('a'), b + 10);
  assert.equal(wallet.take('a', 5.7, 'solo_bet'), 5);
  assert.equal(wallet.balance('a'), b + 5);
  wallet.give('a', 0.4, 'solo_win');
  assert.equal(wallet.balance('a'), b + 5);
  assert.equal(Number.isInteger(wallet.balance('a')), true);
});

test('daily loss limit: counts net spend, blocks new play, resets next day', () => {
  const { clock, wallet, rg } = setup();
  wallet.get('a');
  rg.set('a', { loss: 200 });
  wallet.take('a', 150, 'buy_in');
  assert.doesNotThrow(() => wallet.guard('a'));
  wallet.give('a', 100, 'cash_out');                // returned chips reduce the spend
  assert.equal(rg.state('a').usedLoss, 50);
  wallet.take('a', 200, 'solo_bet');
  assert.throws(() => wallet.guard('a'), /ліміт збитків/i);
  assert.throws(() => wallet.take && wallet.guard('a'), /Повертайтеся завтра/);
  clock.t += 24 * H;
  assert.doesNotThrow(() => wallet.guard('a'));
  assert.equal(rg.state('a').usedLoss, 0);
});

test('lowering a limit is immediate, raising or removing waits 24 h', () => {
  const { clock, rg, wallet } = setup();
  wallet.get('a');
  rg.set('a', { loss: 500 });
  assert.equal(rg.state('a').loss, 500);            // first limit = lowering from "none"
  rg.set('a', { loss: 300 });
  assert.equal(rg.state('a').loss, 300);
  rg.set('a', { loss: 900 });
  assert.equal(rg.state('a').loss, 300);
  assert.equal(rg.state('a').pend.loss.v, 900);
  clock.t += 23 * H;
  assert.equal(rg.state('a').loss, 300);
  clock.t += 2 * H;
  assert.equal(rg.state('a').loss, 900);
  rg.set('a', { loss: null });                      // removing also waits
  assert.equal(rg.state('a').loss, 900);
  clock.t += 25 * H;
  assert.equal(rg.state('a').loss, null);
  assert.throws(() => rg.set('a', { loss: 0 }), /Ліміт збитків/);
  assert.throws(() => rg.set('a', { mins: 99999 }), /Ліміт часу/);
});

test('lowering again cancels a pending raise', () => {
  const { rg, wallet } = setup();
  wallet.get('a');
  rg.set('a', { loss: 300 });
  rg.set('a', { loss: 900 });
  rg.set('a', { loss: 100 });
  assert.equal(rg.state('a').loss, 100);
  assert.equal(rg.state('a').pend.loss, undefined);
});

test('time limit counts the open session', () => {
  const { clock, rg, wallet } = setup();
  wallet.get('a');
  rg.set('a', { mins: 30 });
  rg.open('a');
  clock.t += 20 * 60000;
  assert.doesNotThrow(() => rg.check('a'));
  assert.equal(rg.state('a').usedMins, 20);
  clock.t += 11 * 60000;
  assert.throws(() => rg.check('a'), /ліміт часу/i);
  rg.close('a');
  assert.throws(() => rg.check('a'), /ліміт часу/i);
});

test('pause blocks play, can only be extended, and ends on time', () => {
  const { clock, rg, wallet } = setup();
  wallet.get('a');
  rg.pause('a', 7);
  assert.throws(() => rg.check('a'), /пауз/i);
  rg.pause('a', 1);                                 // shorter pause does not shorten the current one
  assert.ok(rg.state('a').pause >= T0 + 7 * 24 * H);
  assert.throws(() => rg.pause('a', 3), /1, 7 або 30/);
  clock.t += 7 * 24 * H + 1;
  assert.doesNotThrow(() => rg.check('a'));
  assert.equal(rg.brief('a').pause, '');
});

test('a blocked player is not topped up automatically', () => {
  const { wallet, rg } = setup();
  wallet.get('a');
  rg.pause('a', 1);
  assert.equal(wallet.blocked('a'), true);
  wallet.get('b');
  assert.equal(wallet.blocked('b'), false);
});

// ---------- admin: two-step adjust, anti-fraud ----------
function adminSetup() {
  const clock = { t: T0 };
  const wallet = new Wallet(null);
  const meta = new Meta({ wallet, now: () => clock.t });
  const admin = new Admin({ wallet, meta, file: null, adminIds: 'devadm1', now: () => clock.t });
  return { clock, wallet, admin };
}

test('admin adjust needs a reason, then a confirmation token before anything changes', () => {
  const { clock, wallet, admin } = adminSetup();
  wallet.get('tg1');
  const b = wallet.balance('tg1');
  assert.throws(() => admin.prepareAdjust('devadm1', 'tg1', 100, ''), /причину/);
  assert.throws(() => admin.prepareAdjust('devadm1', 'tg1', 0, 'тест тест'), /Сума/);
  assert.throws(() => admin.prepareAdjust('devadm1', 'nobody', 5, 'тест тест'), /не знайдено/);
  const p = admin.prepareAdjust('devadm1', 'tg1', 100, 'компенсація збою');
  assert.equal(wallet.balance('tg1'), b);
  assert.equal(p.after, b + 100);
  assert.throws(() => admin.confirmAdjust('other', p.token), /застаріло/);
  const r = admin.confirmAdjust('devadm1', p.token);
  assert.equal(r.amount, 100);
  assert.equal(wallet.balance('tg1'), b + 100);
  assert.throws(() => admin.confirmAdjust('devadm1', p.token), /застаріло/);   // single use
  const p2 = admin.prepareAdjust('devadm1', 'tg1', -50, 'виправлення');
  clock.t += 3 * 60000;
  assert.throws(() => admin.confirmAdjust('devadm1', p2.token), /застаріло/);
  assert.equal(wallet.balance('tg1'), b + 100);
});

test('anti-fraud flags: shared device, referral from the same device, anomalous win rate', () => {
  const { wallet, admin } = adminSetup();
  const req = (ip, ua = 'UA') => ({ headers: { 'x-forwarded-for': ip, 'user-agent': ua }, socket: {} });
  for (const id of ['tg1', 'tg2', 'tg3']) wallet.get(id);
  admin.fingerprint('tg1', req('1.1.1.1'));
  admin.fingerprint('tg2', req('1.1.1.1'));
  admin.fingerprint('tg3', req('2.2.2.2'));
  wallet.get('tg2').ref = { by: 'tg1' };
  wallet.get('tg3').stats = { hands: 40, wins: 38, best: 0 };
  const kinds = admin.flags().map((f) => f.kind).sort();
  assert.deepEqual(kinds, ['device', 'selfref', 'winrate']);
  assert.ok(!JSON.stringify(wallet.get('tg1').dev).includes('1.1.1.1'));        // only a hash is stored
});
