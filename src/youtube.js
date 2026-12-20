import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIG_BUFFER = 256 * 1024 * 1024;

function baseArgs() {
  const args = ['--no-warnings', '--ignore-config', '--no-progress'];
  if (process.env.YT_COOKIES_FILE) args.push('--cookies', process.env.YT_COOKIES_FILE);
  return args;
}

function isMissingTab(err) {
  const text = String(err?.stderr || err?.message || '');
  return /does not have a .*tab/i.test(text);
}

/** Lists one channel tab ("shorts" or "videos"), newest first. */
async function listTab(channelUrl, tab) {
  try {
    const { stdout } = await run(
      'yt-dlp',
      [...baseArgs(), '--flat-playlist', '-J', `${channelUrl}/${tab}`],
      { maxBuffer: BIG_BUFFER },
    );
    const data = JSON.parse(stdout);
    return (data.entries || [])
      .filter((e) => e && e.id)
      .map((e) => ({ id: e.id, kind: tab === 'shorts' ? 'short' : 'video', title: e.title || '' }));
  } catch (err) {
    if (isMissingTab(err)) return [];
    throw err;
  }
}

/** Returns { shorts, videos }, each newest first. */
export async function listChannel(channelUrl, types) {
  const shorts = await listTab(channelUrl, 'shorts');
  const videos = types === 'all' ? await listTab(channelUrl, 'videos') : [];
  return { shorts, videos };
}

export async function fetchMeta(id) {
  const { stdout } = await run(
    'yt-dlp',
    [...baseArgs(), '-J', '--skip-download', `https://www.youtube.com/watch?v=${id}`],
    { maxBuffer: BIG_BUFFER },
  );
  const d = JSON.parse(stdout);
  return {
    title: d.title || '',
    description: d.description || '',
    duration: typeof d.duration === 'number' ? d.duration : null,
    uploadDate: d.upload_date || null,
  };
}

export async function download(id, outPath) {
  await run(
    'yt-dlp',
    [
      ...baseArgs(),
      '-f', 'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', outPath,
      `https://www.youtube.com/watch?v=${id}`,
    ],
    { maxBuffer: BIG_BUFFER },
  );
}
