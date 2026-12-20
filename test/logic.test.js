import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueueNew, pickNext } from '../src/state.js';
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
