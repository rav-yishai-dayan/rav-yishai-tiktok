import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const fileFor = (name) => new URL(`../${name}`, import.meta.url);

const EMPTY = {
  version: 2,
  initialized: false,
  known: [], // every YouTube id ever seen
  fresh: [], // new uploads, always sent first: { id, kind, title }
  backlog: [], // older videos, sent only with leftover capacity
  sent: [], // { id, kind, title, source, at, publishId }
  skipped: [], // { id, reason, at }
  failed: [], // gave up after repeated errors: { id, error, at }
  attempts: {}, // id -> failed attempt count
};

let currentFile = fileFor('state.json');

export function loadState(name = 'state.json') {
  currentFile = fileFor(name);
  if (!existsSync(currentFile)) return structuredClone(EMPTY);
  return { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(currentFile, 'utf8')) };
}

export function saveState(state) {
  writeFileSync(currentFile, JSON.stringify(state, null, 2) + '\n');
}

/** a1, b1, a2, b2, ... so old shorts and old lessons alternate. */
function interleave(a, b) {
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

/**
 * First run: everything already on the channel goes to the backlog, ordered per `order`.
 * Later runs: anything not seen before is a new upload and goes to `fresh`, oldest of them first.
 */
export function enqueueNew(state, { shorts, videos }, order) {
  const known = new Set(state.known);
  const freshShorts = shorts.filter((v) => !known.has(v.id));
  const freshVideos = videos.filter((v) => !known.has(v.id));

  if (!state.initialized) {
    const arrange = (list) => (order === 'oldest' ? [...list].reverse() : list);
    state.backlog.push(...interleave(arrange(freshShorts), arrange(freshVideos)));
    state.initialized = true;
  } else {
    // channel lists are newest first; publish new uploads in the order they were made
    state.fresh.push(...[...freshShorts].reverse(), ...[...freshVideos].reverse());
  }
  const added = [...freshShorts, ...freshVideos];
  state.known.push(...added.map((v) => v.id));
  return added.length;
}

export function sentInLast24h(state, now = Date.now(), source) {
  const dayAgo = now - 24 * 60 * 60 * 1000;
  return state.sent.filter((s) => Date.parse(s.at) > dayAgo && (!source || s.source === source)).length;
}

/**
 * Picks the next item: new uploads first (up to maxPerDay),
 * old material up to (maxPerDay - reserveForNew) per day, never above maxPerDay in total.
 */
export function pickNext(state, { maxPerDay, reserveForNew }, now = Date.now()) {
  const total = sentInLast24h(state, now);
  if (total >= maxPerDay) return null;
  if (state.fresh.length) return { source: 'fresh', item: state.fresh[0] };
  const backlogSent = sentInLast24h(state, now, 'backlog');
  if (state.backlog.length && backlogSent < maxPerDay - reserveForNew) return { source: 'backlog', item: state.backlog[0] };
  return null;
}
