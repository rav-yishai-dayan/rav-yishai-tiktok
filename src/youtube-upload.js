import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

export async function youtubeAccessToken({ clientId, clientSecret, refreshToken }) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`YouTube auth failed: ${json.error} ${json.error_description || ''}`);
  return json.access_token;
}

/** Uploads one file to the channel the token belongs to. Returns the new video id. */
export async function uploadToYouTube(accessToken, file, { title, description = '', privacy = 'public' }) {
  const size = statSync(file).size;
  const init = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/*',
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify({
      // YouTube titles are capped at 100 characters and may not contain < or >.
      snippet: { title: title.replace(/[<>]/g, '').slice(0, 100), description, categoryId: '27', defaultLanguage: 'he' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!init.ok) throw new Error(`YouTube upload init failed: ${init.status} ${await init.text()}`);
  const location = init.headers.get('location');

  const put = await fetch(location, {
    method: 'PUT',
    headers: { 'Content-Type': 'video/*', 'Content-Length': String(size) },
    body: Readable.toWeb(createReadStream(file)),
    duplex: 'half',
  });
  const json = await put.json().catch(() => ({}));
  if (!put.ok) throw new Error(`YouTube upload failed: ${put.status} ${JSON.stringify(json.error || json)}`);
  return json.id;
}
