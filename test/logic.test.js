import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueueNew, pickNext, loadState } from '../src/state.js';
import { planChunks } from '../src/tiktok.js';

const MB = 1024 * 1024;
const empty = () => ({ initialized: false, known: [], fresh: [], backlog: [], sent: [], skipped: [], failed: [], attempts: {} });
const v = (id) => ({ id, kind: 'short', title: id });
const limits = { maxPerDay: 5, reserveForNew: 2 };
const sentAt = (n, source) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, source, at: new Date().toISOString() }));

test('first run puts existing videos in backlog, oldest first', () => {
  const s = empty();
  enqueueNew(s, { shorts: [v('c'), v('b'), v('a')], videos: [] }, 'oldest');
  assert.deepEqual(s.backlog.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(s.fresh.length, 0);
});

test('later uploads go to fresh, in upload order', () => {
  const s = empty();
  enqueueNew(s, { shorts: [v('a')], videos: [] }, 'oldest');
  enqueueNew(s, { shorts: [v('c'), v('b'), v('a')], videos: [] }, 'oldest');
  assert.deepEqual(s.fresh.map((x) => x.id), ['b', 'c']);
});

test('fresh is picked before backlog', () => {
  const s = { ...empty(), fresh: [v('new')], backlog: [v('old')] };
  assert.equal(pickNext(s, limits).item.id, 'new');
});

test('backlog stops at maxPerDay - reserveForNew', () => {
  const s = { ...empty(), backlog: [v('old')], sent: sentAt(3, 'backlog') };
  assert.equal(pickNext(s, limits), null);
});

test('fresh still goes out when backlog is capped', () => {
  const s = { ...empty(), fresh: [v('new')], backlog: [v('old')], sent: sentAt(4, 'backlog') };
  assert.equal(pickNext(s, limits).item.id, 'new');
});

test('nothing goes out once the daily cap is full', () => {
  const s = { ...empty(), fresh: [v('new')], sent: sentAt(5, 'fresh') };
  assert.equal(pickNext(s, limits), null);
});

test('chunk plan follows TikTok rules', () => {
  assert.deepEqual(planChunks(3 * MB), { chunkSize: 3 * MB, count: 1 });
  assert.deepEqual(planChunks(64 * MB), { chunkSize: 64 * MB, count: 1 });
  const big = planChunks(205 * MB + 123);
  assert.equal(big.chunkSize, 10 * MB);
  assert.equal(big.count, 20); // last chunk is 15MB + 123 bytes, under the 128MB limit
});

test('first run interleaves old shorts and lessons', () => {
  const s = empty();
  enqueueNew(s, { shorts: [v('s2'), v('s1')], videos: [v('l3'), v('l2'), v('l1')] }, 'oldest');
  assert.deepEqual(s.backlog.map((x) => x.id), ['s1', 'l1', 's2', 'l2', 'l3']);
});

test('daily mix: new short + new lesson, then 3 old', () => {
  const s = empty();
  enqueueNew(s, { shorts: [v('os2'), v('os1')], videos: [v('ol2'), v('ol1')] }, 'oldest');
  enqueueNew(s, { shorts: [v('ns'), v('os2'), v('os1')], videos: [v('nl'), v('ol2'), v('ol1')] }, 'oldest');
  const picked = [];
  for (let i = 0; i < 10; i++) {
    const p = pickNext(s, limits);
    if (!p) break;
    s[p.source].shift();
    s.sent.push({ id: p.item.id, source: p.source, at: new Date().toISOString() });
    picked.push(p.item.id);
  }
  assert.deepEqual(picked, ['ns', 'nl', 'os1', 'ol1', 'os2']);
});

test('new uploads go to the Kol HaLashon and YouTube outbox, old material does not', () => {
  const s = loadState('nonexistent-test-state.json');
  enqueueNew(s, { shorts: [{ id: 'o1' }], videos: [], mishnayot: [{ id: 'm0' }] }, 'oldest', ['kh', 'yt']);
  assert.deepEqual(s.outbox.kh, []);
  enqueueNew(s, { shorts: [{ id: 'n1' }, { id: 'o1' }], videos: [], mishnayot: [{ id: 'm1' }, { id: 'm0' }], oldOnly: [{ id: 'x1' }] }, 'oldest', ['kh', 'yt']);
  assert.deepEqual(s.outbox.kh.map((i) => i.id), ['n1', 'm1']);
  assert.deepEqual(s.outbox.yt.map((i) => i.id), ['n1', 'm1']);
  assert.deepEqual(s.fresh.map((i) => i.id), ['n1', 'm1']);
  assert.ok(s.backlog.some((i) => i.id === 'x1'), 'old-only folder goes to the TikTok backlog');
});
