// Deletes a Drive file only after the bot has itself confirmed the video on every platform it belongs on.
const DAY = 24 * 60 * 60 * 1000;
export const PURGE_AFTER_DAYS = 7;

/**
 * Where an item must be confirmed before its Drive file may go.
 * New uploads: TikTok, Kol HaLashon and YouTube. The "old, TikTok only" folder: TikTok.
 * Anything else (material that was in the folders when the bot started): never deleted by the bot.
 */
export function requiredFor(item) {
  if (item.kind === 'old') return ['tt'];
  // Kol HaLashon is uploaded by hand for now, so deletion waits only for TikTok and YouTube.
  if (item.everywhere) return ['tt', 'yt'];
  return null;
}

export function confirm(state, id, where) {
  state.confirmed[id] ??= {};
  state.confirmed[id][where] ??= new Date().toISOString();
}

/** Items confirmed everywhere they belong and not trashed yet. */
export function readyToTrash(state) {
  const trashed = new Set(state.trashed.map((t) => t.id));
  return Object.values(state.items).filter((item) => {
    const need = requiredFor(item);
    if (!need || trashed.has(item.id)) return false;
    const got = state.confirmed[item.id] || {};
    return need.every((w) => got[w]);
  });
}

/** Trashed by the bot at least PURGE_AFTER_DAYS ago and not purged yet. */
export function readyToPurge(state, now = Date.now()) {
  return state.trashed.filter((t) => !t.purged && now - Date.parse(t.at) >= PURGE_AFTER_DAYS * DAY);
}

/**
 * Matches TikTok drafts the bot sent to videos now published on the account:
 * published after the draft was sent, with the same length (within 2 seconds), each TikTok video used once.
 */
export function matchTikTok(state, published) {
  const claimed = new Set(state.ttClaimed);
  const matches = [];
  for (const sent of state.sent) {
    if (state.confirmed[sent.id]?.tt) continue;
    const item = state.items[sent.id];
    if (!item?.duration || !requiredFor(item)) continue; // without a known length there is no safe match
    const sentAt = Date.parse(sent.at) - 60 * 1000;
    const hit = published
      .filter((v) => !claimed.has(v.id) && v.create_time * 1000 >= sentAt && Math.abs(v.duration - item.duration) <= 2)
      .sort((a, b) => a.create_time - b.create_time)[0];
    if (hit) {
      claimed.add(hit.id);
      state.ttClaimed.push(hit.id);
      matches.push({ id: sent.id, tiktokId: hit.id });
    }
  }
  return matches;
}
