import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { loadState, saveState, enqueueNew, pickNext, sentInLast24h } from './state.js';
import { listChannel, fetchMeta, download } from './youtube.js';
import { createDrive } from './drive.js';
import { refreshAccessToken, uploadDraft, waitForInbox } from './tiktok.js';
import { uploadToYouTube } from './youtube-upload.js';
import { listPublishedVideos } from './tiktok.js';
import { googleUserToken, youtubeVideoReady, trashDriveFile, deleteDriveFile, sendMail } from './google-user.js';
import { confirm, readyToTrash, readyToPurge, matchTikTok, requiredFor } from './cleanup.js';

/** Same interface for both sources: list(), meta(item), download(item, file). */
function createSource(cfg) {
  if (cfg.source === 'drive') {
    const drive = createDrive(cfg.drive.saKey);
    return {
      stateFile: 'state-drive.json',
      // Files already in the folders on the first run are old material; anything added later is new.
      allNew: false,
      list: async () => {
        const folder = (id, kind) => (id ? drive.listFolder(id, kind) : []);
        return {
          shorts: await folder(cfg.drive.shortsFolderId, 'short'),
          videos: await folder(cfg.drive.lessonsFolderId, 'video'),
          mishnayot: await folder(cfg.drive.mishnayotFolderId, 'mishna'),
          oldOnly: await folder(cfg.drive.oldOnlyFolderId, 'old'),
        };
      },
      meta: async (item) => ({ title: item.title, description: '', duration: item.duration ?? null }),
      download: (item, file) => drive.download(item.id, file),
      link: (item) => `https://drive.google.com/file/d/${item.id}/view`,
      describe: async () => {
        const name = async (id) => (id ? `"${await drive.folderName(id)}"` : '(לא הוגדרה)');
        return [
          `שורטים: ${await name(cfg.drive.shortsFolderId)}`,
          `שיעורים: ${await name(cfg.drive.lessonsFolderId)}`,
          `משניות: ${await name(cfg.drive.mishnayotFolderId)}`,
          `ישנים לטיקטוק בלבד: ${await name(cfg.drive.oldOnlyFolderId)}`,
        ].join(' | ');
      },
    };
  }
  return {
    stateFile: 'state.json',
    allNew: false,
    list: () => listChannel(cfg.channelUrl, cfg.types),
    meta: (item) => fetchMeta(item.id),
    download: (item, file) => download(item.id, file),
    link: (item) => `https://youtu.be/${item.id}`,
  };
}

const MAX_ATTEMPTS = 3;

function summary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}

function captionFor(meta) {
  const firstLines = meta.description.split('\n').filter(Boolean).slice(0, 3).join('\n');
  return [meta.title, firstLines].filter(Boolean).join('\n\n');
}

async function main() {
  const cfg = loadConfig();
  const source = createSource(cfg);
  const state = loadState(source.stateFile);
  if (source.allNew) state.initialized = true;

  if (source.describe) summary(`### ${await source.describe()}\n`);
  // New Drive uploads are queued for Kol HaLashon and YouTube even before those are connected,
  // so nothing uploaded in the meantime is missed.
  const added = enqueueNew(state, await source.list(), cfg.order, cfg.source === 'drive' ? [cfg.kh && 'kh', cfg.youtube && 'yt'].filter(Boolean) : []);
  summary(`## סטטוס\n- חדשים שזוהו בריצה: ${added}\n- בתור חדשים: ${state.fresh.length}\n- בתור ישנים: ${state.backlog.length}\n- נשלחו ב-24 שעות: ${sentInLast24h(state)}/${cfg.maxPerDay}\n- ממתינים לקול הלשון: ${state.outbox.kh.length}${cfg.kh ? '' : ' (לא מחובר)'}\n- ממתינים ליוטיוב: ${state.outbox.yt.length}${cfg.youtube ? '' : ' (לא מחובר)'}`);

  if (process.env.KH_PROBE === '1') {
    if (!cfg.kh) throw new Error('KH_PROBE needs KH_USER and KH_PASSWORD');
    const { createKolHalashon } = await import('./kolhalashon.js');
    const kh = await createKolHalashon(cfg.kh);
    try {
      await kh.probe();
      summary('\nבדיקת קול הלשון: נכנסתי ופתחתי את טופס ההעלאה בלי לשלוח. הצילומים ב-artifact בשם kh-debug.');
    } finally {
      await kh.close();
    }
    saveState(state);
    return;
  }

  if (cfg.dryRun) {
    summary('\nDRY_RUN: לא נשלח כלום לטיק טוק.');
    saveState(state);
    return;
  }

  try {
    await sendToTikTok(cfg, source, state);
  } finally {
    saveState(state);
  }
  await sendToDestinations(cfg, source, state);
  saveState(state);
  if (cfg.cleanup) {
    try {
      await verifyAndCleanup(cfg, state, tiktokToken);
    } catch (err) {
      summary(`\nבדיקה/ניקוי נכשלו, לא נמחק כלום: ${err.message}`);
    }
    saveState(state);
  }
}

let tiktokToken; // set when TikTok is used in this run

/**
 * Confirms each upload on the platform itself, then trashes the Drive file only when every platform it
 * belongs on is confirmed. Files the bot trashed a week ago are then deleted for good.
 */
async function verifyAndCleanup(cfg, state, ttToken) {
  if (!cfg.youtube) throw new Error('הניקוי דורש את החיבור לחשבון הגוגל של הרב');
  const gToken = await googleUserToken(cfg.youtube);
  const pending = (where) => (d) => state.items[d.id] && requiredFor(state.items[d.id]) && !state.confirmed[d.id]?.[where];

  // YouTube: the video exists and finished processing.
  for (const d of state.done.yt.filter(pending('yt'))) {
    if (await youtubeVideoReady(gToken, d.ref)) confirm(state, d.id, 'yt');
  }

  // Kol HaLashon: the shiur is listed in its folder under the same title.
  const khPending = state.done.kh.filter(pending('kh'));
  if (khPending.length && cfg.kh) {
    const kh = await (await import('./kolhalashon.js')).createKolHalashon(cfg.kh);
    try {
      for (const d of khPending) {
        const item = state.items[d.id];
        if (await kh.has({ kind: item.kind, title: item.title })) confirm(state, d.id, 'kh');
      }
    } finally {
      await kh.close();
    }
  }

  // TikTok: a published video of the same length, posted after the draft was sent.
  if (state.sent.some(pending('tt'))) {
    let token = ttToken;
    if (!token) {
      const t = await refreshAccessToken(cfg.tiktok);
      if (t.refreshToken !== cfg.tiktok.refreshToken) writeFileSync('.new_refresh_token', t.refreshToken);
      token = t.accessToken;
    }
    for (const m of matchTikTok(state, await listPublishedVideos(token))) confirm(state, m.id, 'tt');
  }

  const trashedNow = [];
  for (const item of readyToTrash(state)) {
    await trashDriveFile(gToken, item.id);
    state.trashed.push({ id: item.id, title: item.title, at: new Date().toISOString() });
    trashedNow.push(item);
  }
  const purgedNow = [];
  for (const t of readyToPurge(state)) {
    const result = await deleteDriveFile(gToken, t.id);
    t.purged = result;
    if (result === 'deleted') purgedNow.push(t);
  }

  if (trashedNow.length) {
    const where = (i) => (i.kind === 'old' ? 'טיק טוק' : 'טיק טוק, קול הלשון ויוטיוב');
    const lines = trashedNow.map((i) => `- ${i.title} (אומת ב: ${where(i)})`);
    const text = `הסרטונים הבאים אומתו בכל המקומות והועברו לסל המחזור בדרייב.\nאפשר לשחזר אותם מסל המחזור במשך ${7} ימים, ואחר כך הם יימחקו לצמיתות.\n\n${lines.join('\n')}`;
    summary(`\n## הועברו לסל המחזור בדרייב\n${lines.join('\n')}`);
    if (cfg.reportEmail) await sendMail(gToken, cfg.reportEmail, `דוח העלאות: ${trashedNow.length} סרטונים עלו לכל המקומות`, text);
  }
  if (purgedNow.length) summary(`\n## נמחקו לצמיתות מהדרייב (שבוע אחרי סל המחזור)\n${purgedNow.map((t) => `- ${t.title}`).join('\n')}`);
}

async function sendToTikTok(cfg, source, state) {
  const next = pickNext(state, cfg);
  if (!next) {
    summary('\nטיק טוק: אין מה לשלוח כרגע (התור ריק או שהמכסה היומית מלאה).');
    return;
  }

  const tokens = await refreshAccessToken(cfg.tiktok);
  tiktokToken = tokens.accessToken;
  if (tokens.refreshToken !== cfg.tiktok.refreshToken) writeFileSync('.new_refresh_token', tokens.refreshToken);

  let sentThisRun = 0;
  for (let pick = next; pick && sentThisRun < cfg.maxPerRun; pick = pickNext(state, cfg)) {
    const { source: queueName, item } = pick;
    const queue = state[queueName];
    const file = join(tmpdir(), `${item.id}.mp4`);

    try {
      const meta = await source.meta(item);
      if (cfg.maxDurationSec && meta.duration && meta.duration > cfg.maxDurationSec) {
        queue.shift();
        state.skipped.push({ id: item.id, reason: `duration ${meta.duration}s`, at: new Date().toISOString() });
        summary(`\nדילגתי על ${item.id}: ארוך מדי (${meta.duration} שניות).`);
        continue;
      }

      await source.download(item, file);
      const publishId = await uploadDraft(tokens.accessToken, file);
      await waitForInbox(tokens.accessToken, publishId);

      queue.shift();
      delete state.attempts[item.id];
      state.sent.push({ id: item.id, kind: item.kind, title: meta.title, source: queueName, at: new Date().toISOString(), publishId });
      state.items[item.id] ??= { id: item.id, kind: item.kind, title: item.title, duration: item.duration ?? null, everywhere: !!item.everywhere };
      sentThisRun++;

      summary(`\n## נשלח לטיוטות בטיק טוק (${queueName === 'fresh' ? 'חדש' : 'ישן'})\n${source.link(item)}\n\nכיתוב להעתקה:\n\`\`\`\n${captionFor(meta)}\n\`\`\``);
    } catch (err) {
      if (err.isThrottle) {
        summary(`\nטיק טוק ביקשה להאט (${err.code}). ננסה בריצה הבאה.`);
        break;
      }
      const attempts = (state.attempts[item.id] || 0) + 1;
      state.attempts[item.id] = attempts;
      summary(`\nשגיאה ב-${item.id} (ניסיון ${attempts}/${MAX_ATTEMPTS}): ${err.message}`);
      if (attempts >= MAX_ATTEMPTS) {
        queue.shift();
        delete state.attempts[item.id];
        state.failed.push({ id: item.id, error: err.message, at: new Date().toISOString() });
      }
      break; // stop this run on errors, avoid hammering
    } finally {
      rmSync(file, { force: true });
    }
  }
}

const DEST_NAMES = { kh: 'קול הלשון', yt: 'יוטיוב' };

/** New uploads go to Kol HaLashon and YouTube too; an error there never blocks TikTok or the other one. */
async function sendToDestinations(cfg, source, state) {
  const work = [cfg.kh && 'kh', cfg.youtube && 'yt'].filter((d) => d && state.outbox[d].length);
  if (!work.length) return;

  let kh;
  let ytToken;
  const files = new Map();
  const fileFor = async (item) => {
    if (!files.has(item.id)) {
      const file = join(tmpdir(), `dest-${item.id}.mp4`);
      await source.download(item, file);
      files.set(item.id, file);
    }
    return files.get(item.id);
  };

  try {
    for (const dest of work) {
      for (let n = 0; n < cfg.destPerRun && state.outbox[dest].length; n++) {
        const item = state.outbox[dest][0];
        const key = `${dest}:${item.id}`;
        try {
          const file = await fileFor(item);
          let ref;
          if (dest === 'kh') {
            if (!kh) kh = await (await import('./kolhalashon.js')).createKolHalashon(cfg.kh);
            await kh.upload(file, { kind: item.kind, title: item.title });
            ref = cfg.kh.folders[item.kind];
          } else {
            ytToken ??= await googleUserToken(cfg.youtube);
            ref = await uploadToYouTube(ytToken, file, { title: item.title, privacy: cfg.youtube.privacy });
          }
          state.outbox[dest].shift();
          delete state.destAttempts[key];
          state.done[dest].push({ id: item.id, title: item.title, at: new Date().toISOString(), ref });
          summary(`\n## עלה ל${DEST_NAMES[dest]}\n${item.title}${dest === 'yt' ? `\nhttps://youtu.be/${ref}` : ` (תיקייה: ${ref})`}`);
        } catch (err) {
          const attempts = (state.destAttempts[key] || 0) + 1;
          state.destAttempts[key] = attempts;
          summary(`\nשגיאה ב${DEST_NAMES[dest]} עבור "${item.title}" (ניסיון ${attempts}/${MAX_ATTEMPTS}): ${err.message}`);
          if (attempts >= MAX_ATTEMPTS) {
            state.outbox[dest].shift();
            delete state.destAttempts[key];
            state.destFailed[dest].push({ id: item.id, title: item.title, error: err.message, at: new Date().toISOString() });
          }
          break; // next destination; retry this one next run
        }
      }
    }
  } finally {
    if (kh) await kh.close();
    for (const f of files.values()) rmSync(f, { force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
