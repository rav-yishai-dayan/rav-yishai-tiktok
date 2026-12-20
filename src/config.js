function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`Env var ${name} must be a number, got "${raw}"`);
  return n;
}

export function loadConfig() {
  const types = process.env.CONTENT_TYPES || 'shorts';
  const order = process.env.BACKLOG_ORDER || 'oldest';
  if (!['shorts', 'all'].includes(types)) throw new Error('CONTENT_TYPES must be "shorts" or "all"');
  if (!['oldest', 'newest'].includes(order)) throw new Error('BACKLOG_ORDER must be "oldest" or "newest"');

  const dryRun = process.env.DRY_RUN === '1';
  const source = process.env.SOURCE?.trim() || (process.env.DRIVE_FOLDER_ID ? 'drive' : 'youtube');
  if (!['youtube', 'drive'].includes(source)) throw new Error('SOURCE must be "youtube" or "drive"');

  return {
    source,
    channelUrl: source === 'youtube' ? required('YT_CHANNEL_URL').replace(/\/+$/, '') : null,
    drive:
      source === 'drive'
        ? {
            shortsFolderId: required('DRIVE_FOLDER_ID'),
            lessonsFolderId: process.env.DRIVE_LESSONS_FOLDER_ID?.trim() || null,
            saKey: required('GOOGLE_SA_KEY'),
          }
        : null,
    types,
    order,
    maxPerDay: int('MAX_PER_DAY', 5),
    maxPerRun: int('MAX_PER_RUN', 1),
    reserveForNew: int('RESERVE_FOR_NEW', 2), // daily slots the backlog may not use
    maxDurationSec: int('MAX_DURATION_SEC', 0), // 0 = no limit
    dryRun,
    tiktok: dryRun
      ? null
      : {
          clientKey: required('TIKTOK_CLIENT_KEY'),
          clientSecret: required('TIKTOK_CLIENT_SECRET'),
          refreshToken: required('TIKTOK_REFRESH_TOKEN'),
        },
  };
}
