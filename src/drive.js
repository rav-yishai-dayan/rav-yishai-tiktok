import { createSign } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const API = 'https://www.googleapis.com/drive/v3';

const b64url = (s) => Buffer.from(s).toString('base64url');

/** Gets an access token for a Google service account (JSON key in GOOGLE_SA_KEY). */
async function getToken(saKeyJson) {
  const key = JSON.parse(saKeyJson);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: key.token_uri, iat: now, exp: now + 3600 }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const jwt = `${header}.${claims}.${signer.sign(key.private_key, 'base64url')}`;

  const res = await fetch(key.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`Google auth failed: ${json.error} ${json.error_description || ''}`);
  return json.access_token;
}

export function createDrive(saKeyJson) {
  let tokenPromise;
  const token = () => (tokenPromise ??= getToken(saKeyJson));

  async function api(path) {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${await token()}` } });
    if (!res.ok) throw new Error(`Drive ${path.split('?')[0]} failed: ${res.status} ${await res.text()}`);
    return res;
  }

  return {
    async folderName(folderId) {
      const f = await (await api(`/files/${folderId}?fields=name&supportsAllDrives=true`)).json();
      return f.name;
    },

    /** Video files in the folder, newest first. */
    async listFolder(folderId, kind = 'short') {
      const files = [];
      let pageToken = '';
      do {
        const q = encodeURIComponent(`'${folderId}' in parents and mimeType contains 'video/' and trashed = false`);
        const fields = encodeURIComponent('nextPageToken, files(id, name, size, createdTime, videoMediaMetadata)');
        const page = await (
          await api(
            `/files?q=${q}&fields=${fields}&orderBy=createdTime desc&pageSize=100` +
              `&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ''}`,
          )
        ).json();
        files.push(...page.files);
        pageToken = page.nextPageToken || '';
      } while (pageToken);

      return files.map((f) => ({
        id: f.id,
        kind,
        title: f.name.replace(/\.[^.]+$/, ''),
        duration: f.videoMediaMetadata?.durationMillis ? Number(f.videoMediaMetadata.durationMillis) / 1000 : null,
      }));
    },

    async download(fileId, outPath) {
      const res = await api(`/files/${fileId}?alt=media&supportsAllDrives=true`);
      await pipeline(Readable.fromWeb(res.body), createWriteStream(outPath));
    },
  };
}
