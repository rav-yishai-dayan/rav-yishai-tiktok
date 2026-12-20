// One-time sign-in with the rav's Google account (the one that owns the YouTube channel and the Drive folders).
//   node scripts/google-auth.js url          -> prints the link to open
//   node scripts/google-auth.js save <code>  -> writes .new_google_token
import { writeFileSync } from 'node:fs';
import { GOOGLE_USER_SCOPES } from '../src/google-user.js';

const clientId = process.env.YT_CLIENT_ID?.trim();
const clientSecret = process.env.YT_CLIENT_SECRET?.trim();
const redirectUri = 'https://rav-yishai-dayan.github.io/rav-yishai-tiktok/google-callback.html';
const [cmd, code] = process.argv.slice(2);

if (cmd === 'url') {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    scope: GOOGLE_USER_SCOPES.join(' '),
  });
  console.log(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
} else if (cmd === 'save') {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: code.trim(), client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  const json = await res.json();
  if (!res.ok || !json.refresh_token) {
    console.error(`Google sign-in failed: ${json.error || res.status} ${json.error_description || '(no refresh token returned)'}`);
    process.exit(1);
  }
  const missing = GOOGLE_USER_SCOPES.filter((s) => !json.scope.includes(s));
  if (missing.length) {
    console.error(`Connected, but these permissions were not granted: ${missing.join(', ')}`);
    process.exit(1);
  }
  writeFileSync('.new_google_token', json.refresh_token);
  console.log('Google account connected.');
} else {
  console.error('usage: google-auth.js url | save <code>');
  process.exit(1);
}
