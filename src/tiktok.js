import { open, stat } from 'node:fs/promises';

const API = 'https://open.tiktokapis.com/v2';
const MB = 1024 * 1024;
const SINGLE_CHUNK_MAX = 64 * MB;
const CHUNK_SIZE = 10 * MB;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TikTokError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
  /** Errors that mean "stop for now and try again on a later run". */
  get isThrottle() {
    return /^(spam_risk|rate_limit)/.test(this.code || '');
  }
}

async function postForm(path, params) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new TikTokError(
      `TikTok ${path} failed: ${json.error || res.status} ${json.error_description || ''}`.trim(),
      json.error,
    );
  }
  return json;
}

async function api(path, token, body = {}) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  const code = json.error?.code;
  if (!res.ok || (code && code !== 'ok')) {
    throw new TikTokError(`TikTok ${path} failed: ${code || res.status} ${json.error?.message || ''}`.trim(), code);
  }
  return json.data;
}

export function exchangeCode({ clientKey, clientSecret, code, redirectUri }) {
  return postForm('/oauth/token/', {
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
}

export async function refreshAccessToken({ clientKey, clientSecret, refreshToken }) {
  const json = await postForm('/oauth/token/', {
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  return { accessToken: json.access_token, refreshToken: json.refresh_token || refreshToken };
}

/** TikTok rules: under 64MB send in one chunk; otherwise fixed chunks, the last one absorbs the remainder. */
export function planChunks(size) {
  if (size <= 0) throw new Error('Video file is empty');
  if (size <= SINGLE_CHUNK_MAX) return { chunkSize: size, count: 1 };
  return { chunkSize: CHUNK_SIZE, count: Math.floor(size / CHUNK_SIZE) };
}

async function putChunk(url, buf, start, end, total) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${total}` },
      body: buf,
    });
    if (res.ok) return;
    if (attempt === 3) throw new TikTokError(`Chunk upload failed (${res.status}) at bytes ${start}-${end}`);
    await sleep(3000 * attempt);
  }
}

/** Uploads a local mp4 to the creator's TikTok inbox as a draft. Returns publish_id. */
export async function uploadDraft(token, filePath) {
  const { size } = await stat(filePath);
  const { chunkSize, count } = planChunks(size);

  const data = await api('/post/publish/inbox/video/init/', token, {
    source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: count },
  });

  const fh = await open(filePath, 'r');
  try {
    for (let i = 0; i < count; i++) {
      const start = i * chunkSize;
      const end = i === count - 1 ? size - 1 : start + chunkSize - 1;
      const buf = Buffer.alloc(end - start + 1);
      await fh.read(buf, 0, buf.length, start);
      await putChunk(data.upload_url, buf, start, end, size);
    }
  } finally {
    await fh.close();
  }
  return data.publish_id;
}

export async function waitForInbox(token, publishId, timeoutMs = 10 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const d = await api('/post/publish/status/fetch/', token, { publish_id: publishId });
    if (d.status === 'SEND_TO_USER_INBOX' || d.status === 'PUBLISH_COMPLETE') return d.status;
    if (d.status === 'FAILED') throw new TikTokError(`TikTok processing failed: ${d.fail_reason || 'unknown'}`, d.fail_reason);
    await sleep(10_000);
  }
  throw new TikTokError('Timed out waiting for TikTok to process the video');
}

/** Videos published on the account, newest first (needs the video.list scope). */
export async function listPublishedVideos(accessToken, max = 60) {
  const fields = 'id,create_time,duration,title';
  const videos = [];
  let cursor;
  while (videos.length < max) {
    const res = await fetch(`${API}/video/list/?fields=${fields}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ max_count: 20, ...(cursor ? { cursor } : {}) }),
    });
    const json = await res.json().catch(() => ({}));
    const code = json.error?.code;
    if (!res.ok || (code && code !== 'ok')) {
      throw new TikTokError(`TikTok video list failed: ${code || res.status} ${json.error?.message || ''}`.trim(), code);
    }
    videos.push(...(json.data?.videos || []));
    if (!json.data?.has_more) break;
    cursor = json.data.cursor;
  }
  return videos;
}
