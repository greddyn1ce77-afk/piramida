'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { BlackjackHand, botBet, botMove, handInfo, shoe } = require('../server/blackjack');

const seats = (n, stack = 1000) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, stack }));
// deal order: each bettor, then dealer, twice; then hits/dealer draws in order
const rig = (cards) => ({ deck: cards });

test('handInfo: aces count 1 or 11, blackjack only on two cards', () => {
  assert.equal(handInfo(['AS', 'KH']).kind, 'blackjack');
  assert.equal(handInfo(['AS', '5H', '5D']).points, 21);
  assert.equal(handInfo(['AS', '5H', '5D']).kind, 'points');
  assert.equal(handInfo(['AS', 'AH']).points, 12);
  assert.equal(handInfo(['AS', 'AH', '9D']).points, 21);
  assert.equal(handInfo(['KS', 'QH', '5D']).kind, 'bust');
  assert.equal(handInfo(['AS', '6H']).soft, true);
  assert.equal(handInfo(['AS', '6H', '9D']).soft, false);
});

test('shoe is 4 decks and deterministic per seed', () => {
  const a = shoe('seed1'), b = shoe('seed1'), c = shoe('seed2');
  assert.equal(a.length, 208);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a).size, 52);
});

test('bets: validation, deal starts when everyone has decided', () => {
  const h = new BlackjackHand({ seats: seats(2), ante: 10 });
  assert.throws(() => h.bet('p0', 5), /Неприпустима/);
  assert.throws(() => h.bet('p0', 10000), /Неприпустима/);
  h.bet('p0', 50);
  assert.equal(h.phase, 'betting');
  h.skip('p1');
  assert.equal(h.phase, 'playing');
  assert.equal(h.get('p0').cards.length, 2);
  assert.equal(h.get('p1').cards.length, 0);
});

test('nobody bets → cancel', () => {
  const h = new BlackjackHand({ seats: seats(2), ante: 10 });
  h.closeBetting();
  assert.equal(h.finished, true);
  assert.equal(h.result.type, 'cancel');
});

test('player blackjack pays 3:2, dealer stands on 17', () => {
  // p0: AS KH ; dealer: 7S 10D  → dealer 17, no draw
  const h = new BlackjackHand({ seats: seats(1), ante: 10, deck: rig(['AS', '7S', 'KH', '10D', '2C', '3C']).deck });
  h.bet('p0', 100);
  assert.equal(h.get('p0').status, 'blackjack');
  assert.equal(h.phase, 'dealer');
  assert.equal(h.dealerStep(), false); // reveal
  assert.equal(h.dealerStep(), true);
  const r = h.result.rows[0];
  assert.equal(r.outcome, 'blackjack');
  assert.equal(r.delta, 150);
  assert.equal(h.get('p0').stack, 1150);
  assert.equal(h.result.houseDelta, -150);
});

test('dealer blackjack ends the round at once; player blackjack pushes', () => {
  // order: p0, p1, dealer, p0, p1, dealer → p0 10S 9H (19), p1 KC AD (blackjack), dealer AS KD (blackjack)
  const h = new BlackjackHand({ seats: seats(2), ante: 10, deck: ['10S', 'KC', 'AS', '9H', 'AD', 'KD', '2C', '3C'] });
  h.bet('p0', 20);
  h.bet('p1', 20);
  assert.equal(h.phase, 'dealer');
  while (!h.dealerStep());
  assert.equal(h.result.rows.find((r) => r.id === 'p0').outcome, 'lose');
  assert.equal(h.result.rows.find((r) => r.id === 'p1').outcome, 'push');
  assert.equal(h.get('p0').stack, 980);
  assert.equal(h.get('p1').stack, 1000);
});

test('hit, bust, 21 auto-stand, dealer draws to 17', () => {
  // p0: 10S 6H ; dealer: 5S 6D (11) ; hits: p0 gets 5C (21 → auto stand); dealer draws 10C → 21? dealer: 5+6+10=21
  const h = new BlackjackHand({ seats: seats(1), ante: 10, deck: ['10S', '5S', '6H', '6D', '5C', '10C', '3H'] });
  h.bet('p0', 10);
  assert.equal(h.turnId, 'p0');
  h.act('p0', { type: 'hit' });
  assert.equal(h.get('p0').status, 'stand'); // 21 auto-stands
  assert.equal(h.phase, 'dealer');
  while (!h.dealerStep());
  assert.equal(h.result.dealer.points, 21);
  assert.equal(h.result.rows[0].outcome, 'push'); // 21 vs 21 (non-blackjack)
  assert.equal(h.get('p0').stack, 1000);
});

test('bust loses at once and the dealer does not draw when everybody busted', () => {
  const h = new BlackjackHand({ seats: seats(1), ante: 10, deck: ['10S', '5S', '6H', '6D', 'KC', '9C'] });
  h.bet('p0', 10);
  h.act('p0', { type: 'hit' }); // 16 + K = 26
  assert.equal(h.get('p0').status, 'bust');
  assert.equal(h.phase, 'dealer');
  h.dealerStep(); // reveal
  assert.equal(h.dealerStep(), true); // settles without drawing
  assert.equal(h.result.dealer.cards.length, 2);
  assert.equal(h.result.rows[0].delta, -10);
});

test('double: bet doubles, one card, then stand; only on two cards and with enough chips', () => {
  const h = new BlackjackHand({ seats: seats(1, 100), ante: 10, deck: ['6S', '9S', '5H', '8D', '10C', '2C', '3C'] });
  h.bet('p0', 50);
  assert.equal(h.canDouble('p0'), true);
  h.act('p0', { type: 'double' });
  assert.equal(h.get('p0').bet, 100);
  assert.equal(h.get('p0').cards.length, 3);
  assert.equal(h.get('p0').stack, 0);
  assert.equal(h.phase, 'dealer');
  while (!h.dealerStep());
  // player 6+5+10 = 21, dealer 9+8 = 17 → win 100
  assert.equal(h.result.rows[0].delta, 100);
  assert.equal(h.get('p0').stack, 200);
  const g = new BlackjackHand({ seats: seats(1, 100), ante: 10, deck: ['6S', '9S', '5H', '8D', '10C'] });
  g.bet('p0', 60);
  assert.equal(g.canDouble('p0'), false);
  assert.throws(() => g.act('p0', { type: 'double' }), /не вистачає|Не вистачає/i);
});

test('dealer bust pays everyone still in', () => {
  // p0 stands on 18; dealer 10+6 then draws 9 → 25
  const h = new BlackjackHand({ seats: seats(1), ante: 10, deck: ['10S', '10D', '8H', '6D', '9C'] });
  h.bet('p0', 10);
  h.act('p0', { type: 'stand' });
  while (!h.dealerStep());
  assert.equal(h.result.rows[0].outcome, 'win');
  assert.equal(h.get('p0').stack, 1010);
});

test('view hides the hole card until the dealer reveals', () => {
  const h = new BlackjackHand({ seats: seats(1), ante: 10, deck: ['10S', '5S', '6H', '6D', '2C', '3C'] });
  h.bet('p0', 10);
  const v = h.view('p0');
  assert.equal(v.dealer.cards[1], null);
  assert.equal(v.dealer.cards[0], '5S');
  assert.ok(v.legal.canHit);
  h.act('p0', { type: 'stand' });
  h.dealerStep();
  assert.equal(h.view('p0').dealer.cards[1], '6D');
});

test('fuzz: bots always finish, chips are conserved against the house delta', () => {
  let rounds = 0;
  for (let i = 0; i < 3000; i++) {
    const n = 1 + (i % 5);
    const ante = [10, 50, 200][i % 3];
    const h = new BlackjackHand({ seats: seats(n, 5000), ante });
    for (const p of h.players) {
      if (Math.random() < 0.15) h.skip(p.id);
      else h.bet(p.id, botBet(h, p));
    }
    h.closeBetting();
    if (h.result?.type === 'cancel') continue;
    let steps = 0;
    while (h.phase === 'playing') {
      assert.ok(++steps < 500);
      const id = h.turnId;
      if (Math.random() < 0.05) h.forceAct(id);
      else {
        const mv = botMove(h, id);
        try { h.act(id, { type: mv }); } catch (e) { assert.fail(`illegal bot move ${mv}: ${e.message}`); }
      }
    }
    let guard = 0;
    while (!h.dealerStep()) assert.ok(++guard < 40);
    const delta = h.players.reduce((s, p) => s + p.stack - 5000, 0);
    assert.equal(delta, -h.result.houseDelta);
    assert.ok(h.players.every((p) => p.stack >= 0));
    rounds++;
  }
  assert.ok(rounds > 2000);
});

test('late player can join while betting is open', () => {
  const h = new BlackjackHand({ seats: seats(1), ante: 10 });
  assert.equal(h.addLatePlayer({ id: 'late', name: 'L', stack: 500 }), true);
  h.bet('p0', 10);
  assert.equal(h.phase, 'betting');
  h.bet('late', 20);
  assert.equal(h.phase, 'playing');
  assert.equal(h.get('late').cards.length, 2);
  assert.equal(h.addLatePlayer({ id: 'x', name: 'X', stack: 500 }), false);
});
