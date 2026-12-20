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
  outbox: { kh: [], yt: [] }, // new uploads waiting for Kol HaLashon / YouTube
  done: { kh: [], yt: [] }, // { id, at, ref }
  destFailed: { kh: [], yt: [] },
  destAttempts: {}, // "kh:id" -> count
  items: {}, // id -> { id, kind, title, duration, everywhere } for everything the bot tracks
  confirmed: {}, // id -> { tt, kh, yt } times the bot itself found the video there
  ttClaimed: [], // TikTok video ids already matched to a Drive file
  trashed: [], // { id, title, at, purged }
};

let currentFile = fileFor('state.json');

export function loadState(name = 'state.json') {
  currentFile = fileFor(name);
  if (!existsSync(currentFile)) return structuredClone(EMPTY);
  const loaded = { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(currentFile, 'utf8')) };
  for (const k of ['outbox', 'done', 'destFailed']) loaded[k] = { kh: [], yt: [], ...loaded[k] };
  return loaded;
}

export function saveState(state) {
  writeFileSync(currentFile, JSON.stringify(state, null, 2) + '\n');
}

/** a1, b1, c1, a2, b2, c2, ... so the kinds of old material alternate. */
export function interleave(...lists) {
  const out = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

/**
 * First run: everything already on the channel goes to the backlog, ordered per `order`.
 * Later runs: anything not seen before is a new upload and goes to `fresh`, oldest of them first.
 */
export function enqueueNew(state, { shorts, videos, mishnayot = [], oldOnly = [] }, order, destinations = []) {
  const known = new Set(state.known);
  const unseen = (list) => list.filter((v) => !known.has(v.id));
  const freshShorts = unseen(shorts);
  const freshVideos = unseen(videos);
  const freshMishnayot = unseen(mishnayot);

  if (!state.initialized) {
    const arrange = (list) => (order === 'oldest' ? [...list].reverse() : list);
    state.backlog.push(...interleave(arrange(freshShorts), arrange(freshVideos), arrange(freshMishnayot)));
    state.initialized = true;
  } else {
    // lists are newest first; publish new uploads in the order they were made
    const ordered = [...[...freshShorts].reverse(), ...[...freshVideos].reverse(), ...[...freshMishnayot].reverse()].map(
      (v) => ({ ...v, everywhere: true }),
    );
    state.fresh.push(...ordered);
    // Only new uploads go to Kol HaLashon / YouTube: old material is already there.
    for (const d of destinations) state.outbox[d].push(...ordered);
  }
  // Old material added on purpose: TikTok only (as old material), never Kol HaLashon / YouTube.
  const freshOld = unseen(oldOnly);
  state.backlog.push(...(order === 'oldest' ? [...freshOld].reverse() : freshOld));
  const added = [...freshShorts, ...freshVideos, ...freshMishnayot, ...freshOld];
  const everywhere = new Set(state.initialized && state.fresh.length ? state.fresh.filter((v) => v.everywhere).map((v) => v.id) : []);
  for (const v of added) state.items[v.id] = { id: v.id, kind: v.kind, title: v.title, duration: v.duration ?? null, everywhere: everywhere.has(v.id) };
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
