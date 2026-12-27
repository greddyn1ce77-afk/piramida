'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Wallet } = require('../server/wallet');
const { Meta } = require('../server/meta');
const { Admin, parseAdminIds } = require('../server/admin');

const T0 = Date.parse('2026-12-10T09:00:00Z');
function setup(extra = {}) {
  const clock = { t: T0 };
  const wallet = new Wallet(null);
  const meta = new Meta({ wallet, now: () => clock.t });
  const admin = new Admin({ wallet, meta, file: null, adminIds: '728154755, devadm1', now: () => clock.t, ...extra });
  const prev = wallet.onHand;
  wallet.onHand = (id, e) => { prev(id, e); admin.onHand(id, e); };
  const hand = (id, delta, game = 'slots', ante = 10) => wallet.recordHand(id, { ts: clock.t, game, table: game, ante, delta, won: delta > 0 });
  return { clock, wallet, meta, admin, hand };
}

test('ADMIN_IDS: plain Telegram numbers get the tg prefix, dev ids stay as they are', () => {
  const ids = parseAdminIds('728154755, devadm1;  42');
  assert.deepEqual([...ids].sort(), ['devadm1', 'tg42', 'tg728154755']);
  const { admin } = setup();
  assert.ok(admin.isAdmin('tg728154755'));
  assert.ok(!admin.isAdmin('tg1'));
  assert.ok(!new Admin({ wallet: new Wallet(null), meta: new Meta({ wallet: new Wallet(null) }), adminIds: '' }).isAdmin('tg1'));
});

test('stats: turnover, house profit, per game, daily buckets, net per player', () => {
  const { admin, wallet, hand, clock } = setup();
  wallet.get('tg1'); wallet.get('tg2');
  admin.onNew('tg1'); admin.onNew('tg2');
  hand('tg1', -10, 'slots', 10);
  hand('tg1', 40, 'slots', 10);
  hand('tg2', -50, 'poker', 50);
  const o = admin.overview(3);
  assert.equal(o.online, 3);
  assert.equal(o.newToday, 2);
  assert.equal(o.activeToday, 2);
  const last = o.days[o.days.length - 1];
  assert.equal(last.hands, 3);
  assert.equal(last.turnover, 70);
  assert.equal(last.profit, 20);                                   // players lost 60, won 40
  const slots = o.byGame.find((g) => g.game === 'slots');
  assert.deepEqual([slots.hands, slots.turnover, slots.profit], [2, 20, -30]);
  assert.equal(o.topWin[0].id, 'tg1');
  assert.equal(o.topWin[0].net, 30);
  assert.equal(o.days.length, 14);
  clock.t += 24 * 3600 * 1000;                                     // next day: new bucket, old one still in the chart
  hand('tg1', 5);
  const o2 = admin.overview(0);
  assert.equal(o2.days[o2.days.length - 1].hands, 1);
  assert.equal(o2.days[o2.days.length - 2].hands, 3);
  assert.equal(o2.newWeek, 2);
});

test('rocket hands recorded as "crash" count under the Ракета tile', () => {
  const { admin, wallet, hand } = setup();
  wallet.get('a');
  hand('a', 10, 'crash');
  assert.equal(admin.overview(0).byGame[0].game, 'rocket');
});

test('players: search by name or id, give and take chips (take is clamped), history is logged', () => {
  const { admin, wallet } = setup();
  wallet.get('tg1'); wallet.setName('tg1', 'Олена');
  wallet.get('tg2'); wallet.setName('tg2', 'Богдан');
  assert.equal(admin.search('оле').items.length, 1);
  assert.equal(admin.search('tg2').items[0].name, 'Богдан');
  assert.equal(admin.search('').total, 2);
  assert.equal(admin.adjust('devadm1', 'tg1', 500, 'бонус').balance, 1500);
  const r = admin.adjust('devadm1', 'tg1', -99999, 'штраф');
  assert.equal(r.amount, -1500);
  assert.equal(wallet.balance('tg1'), 0);
  assert.throws(() => admin.adjust('devadm1', 'tg1', 0), /Сума/);
  assert.throws(() => admin.adjust('devadm1', 'nobody', 5), /не знайдено/);
  const log = admin.logList();
  assert.equal(log[0].action, 'take');
  assert.equal(log[0].targetName, 'Олена');
  assert.equal(log[1].details.reason, 'бонус');
});

test('bans: stored with reason, admins cannot be banned, unban works', () => {
  const { admin, wallet } = setup();
  wallet.get('tg1'); wallet.get('devadm1');
  admin.ban('devadm1', 'tg1', 'мультиакаунт');
  assert.equal(admin.isBanned('tg1').reason, 'мультиакаунт');
  assert.equal(admin.search('tg1').items[0].banned, true);
  assert.throws(() => admin.ban('devadm1', 'devadm1', ''), /Адміна/);
  admin.unban('devadm1', 'tg1');
  assert.equal(admin.isBanned('tg1'), null);
  assert.throws(() => admin.unban('devadm1', 'tg1'), /не в бані/);
});

test('maintenance: a game can be switched off and on, unknown games are refused, rocket aliases crash', () => {
  const { admin } = setup();
  admin.setMaint('devadm1', 'poker', true);
  assert.ok(admin.isDown('poker'));
  assert.ok(!admin.isDown('seka'));
  admin.setMaint('devadm1', 'rocket', true);
  assert.ok(admin.isDown('crash'));
  assert.deepEqual(admin.maintList().sort(), ['poker', 'rocket']);
  admin.setMaint('devadm1', 'poker', false);
  assert.ok(!admin.isDown('poker'));
  assert.throws(() => admin.setMaint('devadm1', 'chess', true), /Невідома/);
});

test('economy: overrides change the case, quest rewards and referral rules; bad values are refused; reset restores', () => {
  const { admin, meta, wallet, hand } = setup();
  const before = meta.caseStatus('a').items.length;
  admin.setEconomy('devadm1', { caseItems: [[10, 1], [20, 1]] });
  const st = meta.caseStatus('a');
  assert.equal(st.items.length, 2);
  assert.equal(st.items[0].chance, 50);
  admin.setEconomy('devadm1', { questRewards: { d_warm: 777 } });
  for (let i = 0; i < 5; i++) hand('a', 1);
  assert.equal(meta.quests('a').items.find((i) => i.id === 'd_warm').reward, 777);
  const bal = wallet.balance('a');
  assert.equal(meta.claimQuest('a', 'd_warm'), 777);
  assert.equal(wallet.balance('a'), bal + 777);
  admin.setEconomy('devadm1', { ref: { bonus: 2000, l1: 2, l2: 1, minClaim: 100 } });
  assert.equal(meta.friends('a').rules.bonus, 2000);
  assert.equal(meta.friends('a').min, 100);
  assert.throws(() => admin.setEconomy('devadm1', { caseItems: [[0, 5], [5, 5]] }), /приз/);
  assert.throws(() => admin.setEconomy('devadm1', { ref: { l1: 50 } }), /1-го рівня/);
  assert.throws(() => admin.setEconomy('devadm1', { questRewards: { nope: 1 } }), /Невідоме/);
  assert.equal(meta.friends('a').rules.bonus, 2000);                  // a refused patch changes nothing
  admin.resetEconomy('devadm1');
  assert.equal(meta.caseStatus('a').items.length, before);
  assert.equal(meta.friends('a').rules.bonus, 1000);
});

test('referral bonus and percent follow the configured values', () => {
  const { admin, meta, wallet, hand } = setup();
  wallet.get('inv'); wallet.get('kid');
  admin.setEconomy('devadm1', { ref: { bonus: 300, l1: 10 } });
  meta.attach('kid', 'inv');
  hand('kid', -100, 'slots', 100);
  assert.equal(meta.friends('inv').refBalance, 300 + 10);            // bonus + 10% of the 100 bet
});

test('announcement: shown only while on, text is trimmed and required', () => {
  const { admin } = setup();
  assert.equal(admin.publicAnnouncement(), null);
  assert.throws(() => admin.setAnnouncement('devadm1', '  ', true), /текст/);
  admin.setAnnouncement('devadm1', '  Технічні роботи о 22:00  ', true);
  assert.equal(admin.publicAnnouncement().text, 'Технічні роботи о 22:00');
  admin.setAnnouncement('devadm1', 'Технічні роботи о 22:00', false);
  assert.equal(admin.publicAnnouncement(), null);
});

test('broadcast: only real Telegram players who are not banned, count must be confirmed, blocked users are remembered', async () => {
  const sent = [];
  const tgSend = async (chat, text) => {
    sent.push([chat, text]);
    if (chat === '3') return { ok: false, blocked: true, error: 'Forbidden: bot was blocked by the user' };
    if (chat === '4') return { ok: false, error: 'boom' };
    return { ok: true };
  };
  const { admin, wallet } = setup({ tgSend });
  for (const id of ['tg1', 'tg2', 'tg3', 'tg4', 'tg5', 'dev9']) wallet.get(id);
  admin.ban('devadm1', 'tg5', '');
  assert.equal(admin.bcPreview('Привіт').count, 4);                    // tg1..tg4; dev9 and the banned one are out
  assert.throws(() => admin.bcStart('devadm1', 'Привіт', 3), /Кількість одержувачів/);
  assert.throws(() => admin.bcPreview('   '), /текст/);
  admin.bcStart('devadm1', 'Привіт', 4);
  assert.throws(() => admin.bcStart('devadm1', 'Привіт', 4), /вже триває/);
  for (let i = 0; i < 100 && admin.bc.running; i++) await new Promise((r) => setTimeout(r, 20));
  const st = admin.bcStatus();
  assert.deepEqual([st.sent, st.blocked, st.failed, st.running], [2, 1, 1, false]);
  assert.ok(wallet.users.get('tg3').noTg);
  assert.equal(admin.bcPreview('Ще раз').count, 3);                    // the blocked one is skipped next time
  assert.equal(admin.logList()[0].action, 'broadcast');
});

test('broadcast test goes to the admin only and explains a failure', async () => {
  const sent = [];
  const ok = setup({ tgSend: async (c, t) => { sent.push(c); return { ok: true }; } });
  await ok.admin.bcTest('tg728154755', 'Привіт');
  assert.deepEqual(sent, ['728154755']);
  const bad = setup({ tgSend: async () => ({ ok: false, error: 'chat not found' }) });
  await assert.rejects(bad.admin.bcTest('tg728154755', 'Привіт'), /Start/);
  await assert.rejects(ok.admin.bcTest('devadm1', 'Привіт'), /справжнього/);
});

test('persistence: bans, maintenance, announcement, economy and the log survive a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adm-'));
  const file = path.join(dir, 'admin.json');
  const a = setup({ file });
  a.wallet.get('tg1');
  a.admin.ban('devadm1', 'tg1', 'x');
  a.admin.setMaint('devadm1', 'poker', true);
  a.admin.setAnnouncement('devadm1', 'Привіт', true);
  a.admin.setEconomy('devadm1', { ref: { bonus: 1234 } });
  a.admin.flush();
  const b = setup({ file });
  assert.ok(b.admin.isBanned('tg1'));
  assert.ok(b.admin.isDown('poker'));
  assert.equal(b.admin.publicAnnouncement().text, 'Привіт');
  assert.equal(b.meta.friends('x').rules.bonus, 1234);
  assert.equal(b.admin.logList().length, 4);
});

test('log is capped at 500 entries, newest first', () => {
  const { admin } = setup();
  for (let i = 0; i < 520; i++) admin.setMaint('devadm1', 'poker', i % 2 === 0);
  assert.equal(admin.logList(1000).length, 500);
});

test('avatars: only plain https photo links are kept, the wallet stores and clears them, LIVE and friends carry them', () => {
  const { cleanPhoto } = require('../server/auth');
  assert.equal(cleanPhoto('https://t.me/i/userpic/320/abc.jpg'), 'https://t.me/i/userpic/320/abc.jpg');
  for (const bad of ['http://t.me/a.jpg', 'javascript:alert(1)', 'https://x.io/a"onerror="1', 'https://x.io/' + 'a'.repeat(300), null, 5]) assert.equal(cleanPhoto(bad), null);
  const { wallet, meta, hand } = setup();
  wallet.get('a'); wallet.setPhoto('a', 'https://t.me/i/userpic/320/a.jpg');
  assert.equal(wallet.get('a').photo, 'https://t.me/i/userpic/320/a.jpg');
  hand('a', 600);
  assert.equal(meta.liveFeed(1)[0].ava, 'https://t.me/i/userpic/320/a.jpg');
  wallet.get('b'); meta.attach('b', 'a');
  assert.equal(meta.friends('a').kids[0].ava, null);
  wallet.setPhoto('b', 'https://t.me/i/userpic/320/b.jpg');
  assert.equal(meta.friends('a').kids[0].ava, 'https://t.me/i/userpic/320/b.jpg');
  wallet.setPhoto('a', null);                                        // the player hid the picture in Telegram
  assert.equal(wallet.get('a').photo, undefined);
});

test('ranks: XP is hands + wagered/100, ten ranks, cosmetic only', () => {
  const { RANKS, xpOf, rankOf } = require('../server/rank');
  assert.equal(RANKS.length, 10);
  assert.deepEqual([rankOf(0).lv, rankOf(49).lv, rankOf(50).lv, rankOf(29999).lv, rankOf(30000).lv], [1, 1, 2, 9, 10]);
  const r = rankOf(120);
  assert.deepEqual([r.name, r.nextName, r.from, r.next, r.pct], ['Гравець', 'Азартний', 50, 150, 70]);
  assert.equal(rankOf(99999).pct, 100);
  assert.equal(rankOf(99999).next, null);
  const { wallet, hand } = setup();
  wallet.get('a');
  hand('a', -10, 'slots', 250);
  hand('a', 40, 'slots', 250);
  assert.equal(xpOf(wallet.get('a')), 2 + 5);                          // 2 hands + 500 chips wagered
  assert.equal(wallet.balance('a'), 1000);                               // ranking up never pays chips
});
