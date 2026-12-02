'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { PokerHand, evaluate, botMove } = require('../server/poker');

const seats = (...stacks) => stacks.map((st, i) => ({ id: 'p' + i, name: 'P' + i, stack: st }));
// deck order: hole cards go one at a time starting at the small blind, twice round; then board flop(3) turn river
const D = (...c) => c;

test('evaluate: categories, kickers, wheel straight', () => {
  const e = (s) => evaluate(s.split(' '));
  assert.equal(e('AS KS QS JS 10S 2D 3C').label, 'Роял-флеш');
  assert.equal(e('9S 8S 7S 6S 5S AD AC').label, 'Стріт-флеш');
  assert.equal(e('9S 9H 9D 9C 5S AD AC').label, 'Каре');
  assert.equal(e('9S 9H 9D 5C 5S AD 2C').label, 'Фул-гауз');
  assert.equal(e('9S 9H 9D KC KS KD 2C').label, 'Фул-гауз'); // two trips → full house
  assert.equal(e('AS 3S 7S 9S KS 2D 2C').label, 'Флеш');
  assert.equal(e('AS 2H 3D 4C 5S 9D KC').label, 'Стріт');
  assert.equal(e('AS 2H 3D 4C 5S 9D KC').score < e('2H 3D 4C 5S 6D 9D KC').score, true); // wheel < six-high straight
  assert.equal(e('QS QH QD 5C 8S AD 2C').label, 'Трійка');
  assert.equal(e('QS QH 5D 5C 8S AD 2C').label, 'Дві пари');
  assert.equal(e('QS QH 5D 6C 8S AD 2C').label, 'Пара');
  assert.equal(e('QS 3H 5D 6C 8S AD 2C').label, 'Старша карта');
  // kickers
  assert.ok(e('AS AH KD 5C 8S 3D 2C').score > e('AD AC QD 5H 8D 3S 2H').score);
  assert.ok(e('AS AH KD KC 8S 3D 2C').score > e('AD AC QD QH 8D 3S 2H').score);
  assert.ok(e('9S 9H 9D 9C 5S AD AC').score < e('KS KH KD KC 2S AD AC').score);
});

test('blinds: heads-up button is the small blind and acts first; 3+ seats UTG acts first', () => {
  const h = new PokerHand({ seats: seats(1000, 1000), ante: 10, button: 0, deck: D('2S','3S','4S','5S','6S','7S','8S','9S','10S','JS','QS','KS') });
  assert.equal(h.get('p0').bet, 5);
  assert.equal(h.get('p1').bet, 10);
  assert.equal(h.turnId, 'p0');
  const g = new PokerHand({ seats: seats(1000, 1000, 1000, 1000), ante: 10, button: 0 });
  assert.equal(g.get('p1').bet, 5);
  assert.equal(g.get('p2').bet, 10);
  assert.equal(g.turnId, 'p3');
  g.act('p3', { type: 'call' });
  assert.equal(g.turnId, 'p0');
});

test('fold wins without a showdown and reveals nothing', () => {
  const h = new PokerHand({ seats: seats(1000, 1000), ante: 10 });
  h.act('p0', { type: 'fold' });
  assert.equal(h.finished, true);
  assert.equal(h.result.showdown, false);
  assert.equal(h.get('p1').stack, 1005);
  assert.equal(h.get('p0').stack, 995);
  assert.ok(h.result.rows.every((r) => r.cards === null));
});

test('check-down to showdown: best hand wins the pot', () => {
  // p0 (SB/button) AA vs p1 KK, board dry
  const deck = D('AS', 'KS', 'AH', 'KH', '2C', '7D', '9H', '4S', 'JD');
  const h = new PokerHand({ seats: seats(1000, 1000), ante: 10, deck, button: 0 });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'check' });
  for (let i = 0; i < 3; i++) { h.act('p1', { type: 'check' }); h.act('p0', { type: 'check' }); }
  assert.equal(h.finished, true);
  assert.equal(h.board.length, 5);
  assert.equal(h.result.showdown, true);
  assert.equal(h.get('p0').stack, 1010);
  assert.equal(h.get('p1').stack, 990);
  assert.equal(h.result.rows[0].label, 'Пара');
});

test('raise rules: min raise, re-raise size, all-in for less allowed', () => {
  const h = new PokerHand({ seats: seats(1000, 1000, 1000), ante: 10, button: 0 });
  // p0 button acts first (UTG in 3-handed)
  assert.throws(() => h.act('p0', { type: 'raise', amount: 15 }), /Мінімальний рейз до 20/);
  h.act('p0', { type: 'raise', amount: 30 });
  assert.equal(h.currentBet, 30);
  assert.throws(() => h.act('p1', { type: 'raise', amount: 40 }), /Мінімальний рейз до 50/);
  h.act('p1', { type: 'raise', amount: 50 });
  assert.equal(h.lastRaise, 20);
  h.act('p2', { type: 'call' });
  h.act('p0', { type: 'call' });
  assert.equal(h.street, 'flop');
  assert.equal(h.pot, 150);
});

test('short all-in raise does not reopen raising for players who already acted', () => {
  // p0 BTN, p1 SB, p2 BB, 3-handed. p0 opens to 100, p1 calls, p2 (short, 130 total) shoves for 130 (inc 30 < 90)
  const h = new PokerHand({ seats: seats(1000, 1000, 130), ante: 10, button: 0 });
  h.act('p0', { type: 'raise', amount: 100 });
  h.act('p1', { type: 'call' });
  h.act('p2', { type: 'allin' });
  assert.equal(h.currentBet, 130);
  assert.equal(h.turnId, 'p0');
  assert.equal(h.legalFor('p0').canRaise, false);
  assert.throws(() => h.act('p0', { type: 'raise', amount: 400 }), /Рейзити/);
  h.act('p0', { type: 'call' });
  assert.equal(h.legalFor('p1').canRaise, false);
  h.act('p1', { type: 'call' });
  assert.equal(h.street, 'flop');
});

test('all-in preflop runs the board out and builds side pots', () => {
  // p0 button 100, p1 SB 300, p2 BB 1000. All go all-in/call. Cards: p0 AA, p1 KK, p2 QQ → p0 wins main, p1 wins side
  // deal order starts at SB (p1): p1,p2,p0 then p1,p2,p0
  const deck = D('KS', 'QS', 'AS', 'KH', 'QH', 'AH', '2C', '7D', '9H', '4S', 'JD');
  const h = new PokerHand({ seats: seats(100, 300, 1000), ante: 10, deck, button: 0 });
  h.act('p0', { type: 'allin' });
  h.act('p1', { type: 'allin' });
  h.act('p2', { type: 'call' });
  assert.equal(h.phase, 'runout');
  assert.ok(h.view('p2').players.find((p) => p.id === 'p0').cards[0] === 'AS'); // all-in hands are shown
  let guard = 0;
  while (!h.runoutStep()) assert.ok(++guard < 5);
  const r = h.result;
  assert.equal(r.pots.length, 2);
  assert.deepEqual(r.pots[0].winners, ['p0']);
  assert.equal(r.pots[0].amount, 300);
  assert.deepEqual(r.pots[1].winners, ['p1']);
  assert.equal(r.pots[1].amount, 400);
  assert.equal(h.get('p0').stack, 300);
  assert.equal(h.get('p1').stack, 400);
  assert.equal(h.get('p2').stack, 700); // p2 only had to call 300, the rest stays in the stack
});

test('split pot: odd chip goes to the first winner left of the button', () => {
  // everybody plays the royal flush on the board. button p0, p1 = SB folds, p0 and p2 are all-in for 100
  const deck = D('2C', '3C', '2D', '3D', '4H', '4D', 'AS', 'KS', 'QS', 'JS', '10S');
  const h = new PokerHand({ seats: seats(100, 100, 100), ante: 10, deck, button: 0 });
  h.act('p0', { type: 'allin' });
  h.act('p1', { type: 'fold' });
  h.act('p2', { type: 'call' });
  while (!h.runoutStep());
  assert.equal(h.result.pots[0].amount, 205);
  assert.equal(h.get('p0').stack, 102);
  assert.equal(h.get('p2').stack, 103); // p2 sits first to the left of the button among the winners
  assert.equal(h.get('p1').stack, 95);
});

test('blind posting with a short stack puts the player all-in', () => {
  const h = new PokerHand({ seats: seats(1000, 6), ante: 10, button: 0 });
  assert.equal(h.get('p1').status, 'allin');
  assert.equal(h.get('p1').bet, 6);
  assert.equal(h.turnId, 'p0');
  h.act('p0', { type: 'call' });
  while (h.phase === 'runout' && !h.runoutStep());
  assert.equal(h.finished, true);
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 1006);
});

test('view hides other hole cards until showdown', () => {
  const h = new PokerHand({ seats: seats(1000, 1000, 1000), ante: 10 });
  const v = h.view('p0');
  assert.ok(v.players.find((p) => p.id === 'p0').cards.every(Boolean));
  assert.deepEqual(v.players.find((p) => p.id === 'p1').cards, [null, null]);
  assert.ok(v.legal && v.legal.canCall);
  assert.equal(h.view('p1').legal, null);
});

test('fuzz: random legal play always terminates and conserves chips', () => {
  for (let i = 0; i < 4000; i++) {
    const n = 2 + (i % 5);
    const ante = [10, 50, 200][i % 3];
    const st = Array.from({ length: n }, () => ante * (3 + Math.floor(Math.random() * 120)));
    const total = st.reduce((a, b) => a + b, 0);
    const h = new PokerHand({ seats: seats(...st), ante, button: i % n });
    let steps = 0;
    while (!h.finished) {
      assert.ok(++steps < 400, 'hand did not terminate');
      if (h.phase === 'runout') { h.runoutStep(); continue; }
      const id = h.turnId;
      const lg = h.legalFor(id);
      const r = Math.random();
      let a;
      if (i % 2 === 0) a = botMove(h, id);
      else if (r < 0.12) a = { type: 'fold' };
      else if (r < 0.5) a = lg.canCall ? { type: 'call' } : { type: 'check' };
      else if (lg.canRaise) a = r < 0.6 ? { type: 'allin' } : { type: 'raise', amount: lg.minRaiseTo + Math.floor(Math.random() * (lg.maxRaiseTo - lg.minRaiseTo + 1)) };
      else a = lg.canCall ? { type: 'call' } : { type: 'check' };
      try { h.act(id, a); } catch (e) { assert.fail(`illegal ${JSON.stringify(a)} ${JSON.stringify(lg)}: ${e.message}`); }
    }
    assert.equal(h.players.reduce((s, p) => s + p.stack, 0), total);
    assert.equal(h.result.rows.reduce((s, r) => s + r.delta, 0), 0);
    assert.ok(h.players.every((p) => p.stack >= 0));
  }
});
