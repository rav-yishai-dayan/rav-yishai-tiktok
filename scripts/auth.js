// One-time TikTok login, run on your own computer.
//   node scripts/auth.js url          -> prints the login link
//   node scripts/auth.js code <CODE>  -> prints the refresh token for GitHub secrets
// Needs env: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI
import { randomBytes } from 'node:crypto';
import { exchangeCode } from '../src/tiktok.js';

const [, , cmd, rawCode] = process.argv;
const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
const redirectUri = process.env.TIKTOK_REDIRECT_URI?.trim();

if (!clientKey || !redirectUri) {
  console.error('Set TIKTOK_CLIENT_KEY and TIKTOK_REDIRECT_URI first.');
  process.exit(1);
}

if (cmd === 'url') {
  const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
  url.search = new URLSearchParams({
    client_key: clientKey,
    scope: 'user.info.basic,video.upload,video.list',
    response_type: 'code',
    redirect_uri: redirectUri,
    state: randomBytes(8).toString('hex'),
  }).toString();
  console.log('\nOpen this link in a browser logged in to the rav\'s TikTok account:\n');
  console.log(url.toString() + '\n');
} else if (cmd === 'save' && rawCode) {
  // Used by the "Connect TikTok account" workflow: writes the token to a file, never to the log.
  if (!clientSecret) {
    console.error('TIKTOK_CLIENT_SECRET secret is missing.');
    process.exit(1);
  }
  const { writeFileSync } = await import('node:fs');
  const json = await exchangeCode({ clientKey, clientSecret, code: decodeURIComponent(rawCode.trim()), redirectUri });
  if (!String(json.scope || '').includes('video.upload')) {
    console.error(`Connected, but video.upload was not granted (scopes: ${json.scope}).`);
    process.exit(1);
  }
  writeFileSync('.new_refresh_token', json.refresh_token);
  console.log(`Connected. Scopes: ${json.scope}`);
} else if (cmd === 'code' && rawCode) {
  if (!clientSecret) {
    console.error('Set TIKTOK_CLIENT_SECRET too.');
    process.exit(1);
  }
  const json = await exchangeCode({ clientKey, clientSecret, code: decodeURIComponent(rawCode), redirectUri });
  console.log('\nScopes granted:', json.scope);
  console.log('\nPut this in the GitHub secret TIKTOK_REFRESH_TOKEN:\n');
  console.log(json.refresh_token + '\n');
} else {
  console.log('Usage: node scripts/auth.js url | node scripts/auth.js code <CODE>');
  process.exit(1);
}
