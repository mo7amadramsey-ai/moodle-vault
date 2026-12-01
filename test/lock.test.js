const test = require('node:test'), assert = require('node:assert/strict');
const L = require('../lock');
const MIN = 60000;

test('caps per type', () => {
  assert.equal(L.create('general', 180, 0).remaining, 180 * MIN);
  assert.throws(() => L.create('general', 181));
  assert.throws(() => L.create('playlist', 91));
  assert.throws(() => L.create('video', 91));
  assert.throws(() => L.create('general', 0));
  assert.throws(() => L.create('general', 1.5));
  assert.throws(() => L.create('nope', 10));
});

test('extend adds time, never passes the cap, never shortens', () => {
  const s = L.create('video', 80, 0);
  L.extend(s, 10);
  assert.equal(s.total, 90 * MIN);
  assert.throws(() => L.extend(s, 15));      // over the cap
  assert.throws(() => L.extend(s, -5));      // no shortening
  assert.throws(() => L.extend(s, 0));
  assert.equal(L.room(s), 0);
});

test('tick counts down and ends the session', () => {
  const s = L.create('general', 1, 0);
  L.tick(s, 30000, 30000); assert.equal(s.remaining, 30000); assert.ok(s.active);
  L.tick(s, 40000, 70000); assert.equal(s.remaining, 0); assert.equal(s.active, false);
});

test('restore subtracts the closed gap; moved-back clock gives nothing back', () => {
  const s = L.create('general', 60, 1000);
  const r = L.restore(JSON.parse(JSON.stringify(s)), 1000 + 10 * MIN);
  assert.equal(r.remaining, 50 * MIN);
  const back = L.restore(JSON.parse(JSON.stringify(s)), 500);   // clock went backwards
  assert.equal(back.remaining, 60 * MIN);
  assert.equal(L.restore(JSON.parse(JSON.stringify(s)), 1000 + 61 * MIN).active, false);
});

test('corrupt or finished state is dropped, so a bad file can never lock the PC', () => {
  assert.equal(L.restore(null), null);
  assert.equal(L.restore({ active: true, type: 'general', remaining: NaN, lastWall: 0 }), null);
  assert.equal(L.restore({ active: true, type: 'hack', remaining: 5, lastWall: 0 }), null);
  assert.equal(L.restore({ active: false, type: 'general', remaining: 5, lastWall: 0 }), null);
});

test('restore clamps a tampered remaining to the cap', () => {
  const r = L.restore({ active: true, type: 'video', remaining: 999 * MIN, total: 999 * MIN, lastWall: 0 }, 0);
  assert.equal(r.remaining, 90 * MIN);
});
