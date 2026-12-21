import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueueNew, pickNext, loadState } from '../src/state.js';
import { planChunks } from '../src/tiktok.js';

const MB = 1024 * 1024;
const empty = () => loadState('nonexistent-test-state.json');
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

import { requiredFor, readyToTrash, readyToPurge, matchTikTok, confirm } from '../src/cleanup.js';

function cleanupState() {
  const s = loadState('nonexistent-test-state.json');
  s.items = {
    a: { id: 'a', kind: 'short', title: 'A', duration: 60, everywhere: true },
    b: { id: 'b', kind: 'old', title: 'B', duration: 90 },
    c: { id: 'c', kind: 'short', title: 'C', duration: 30 }, // was in the folder from the start
  };
  return s;
}

test('nothing is deleted until every platform is confirmed', () => {
  const s = cleanupState();
  assert.equal(requiredFor(s.items.c), null);
  confirm(s, 'a', 'tt');
  assert.deepEqual(readyToTrash(s).map((i) => i.id), [], 'TikTok alone is not enough');
  confirm(s, 'a', 'yt');
  confirm(s, 'c', 'tt');
  confirm(s, 'c', 'kh');
  confirm(s, 'c', 'yt');
  assert.deepEqual(readyToTrash(s).map((i) => i.id), ['a'], 'original material is never deleted');
  confirm(s, 'b', 'tt');
  assert.deepEqual(readyToTrash(s).map((i) => i.id).sort(), ['a', 'b']);
});

test('permanent delete only a week after trashing', () => {
  const s = cleanupState();
  const now = Date.parse('2027-01-10T00:00:00Z');
  s.trashed = [
    { id: 'a', at: '2027-01-02T00:00:00Z' },
    { id: 'b', at: '2027-01-05T00:00:00Z' },
  ];
  assert.deepEqual(readyToPurge(s, now).map((t) => t.id), ['a']);
});

test('TikTok match needs same length, posted after sending, each video once', () => {
  const s = cleanupState();
  s.sent = [
    { id: 'a', at: '2027-01-01T10:00:00Z' },
    { id: 'b', at: '2027-01-01T10:00:00Z' },
  ];
  const t = (iso) => Date.parse(iso) / 1000;
  const published = [
    { id: 'v-old', create_time: t('2026-12-01T00:00:00Z'), duration: 60 }, // before sending
    { id: 'v1', create_time: t('2027-01-01T12:00:00Z'), duration: 61 },
    { id: 'v2', create_time: t('2027-01-01T12:05:00Z'), duration: 45 }, // wrong length for both
  ];
  assert.deepEqual(matchTikTok(s, published), [{ id: 'a', tiktokId: 'v1' }]);
  assert.deepEqual(matchTikTok(s, published), [], 'v1 cannot be matched twice');
});
