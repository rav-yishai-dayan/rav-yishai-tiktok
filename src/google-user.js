// Acts as the rav's own Google account (one sign-in): uploads to his YouTube channel, checks the uploads,
// and cleans up Drive files that the bot has confirmed everywhere.
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const GOOGLE_USER_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/gmail.send',
];

export async function googleUserToken({ clientId, clientSecret, refreshToken }) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`Google sign-in failed: ${json.error} ${json.error_description || ''}`);
  return json.access_token;
}

async function call(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  if (!res.ok && res.status !== 204) throw new Error(`${url.split('?')[0]} failed: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

/** True only when YouTube reports the video fully uploaded and processed. */
export async function youtubeVideoReady(token, videoId) {
  const json = await call(token, `https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${videoId}`);
  const v = json?.items?.[0];
  return !!v && v.status?.uploadStatus === 'processed';
}

/** Moves a Drive file to the trash (recoverable for 30 days). */
export function trashDriveFile(token, fileId) {
  return call(token, `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

/** Deletes a Drive file for good. Only called on files the bot trashed itself at least a week earlier. */
export async function deleteDriveFile(token, fileId) {
  const meta = await call(token, `https://www.googleapis.com/drive/v3/files/${fileId}?fields=trashed&supportsAllDrives=true`).catch(() => null);
  if (!meta) return 'gone';
  if (!meta.trashed) return 'restored'; // someone took it out of the trash: keep it
  await call(token, `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, { method: 'DELETE' });
  return 'deleted';
}

/** Sends a plain-text email from the signed-in account. */
export async function sendMail(token, to, subject, text) {
  const raw = [
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text).toString('base64'),
  ].join('\r\n');
  return call(token, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') }),
  });
}
