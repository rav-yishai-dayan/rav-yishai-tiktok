import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { loadState, saveState, enqueueNew, pickNext, sentInLast24h } from './state.js';
import { listChannel, fetchMeta, download } from './youtube.js';
import { refreshAccessToken, uploadDraft, waitForInbox } from './tiktok.js';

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
  const state = loadState();

  const channel = await listChannel(cfg.channelUrl, cfg.types);
  const added = enqueueNew(state, channel, cfg.order);
  summary(`## סטטוס\n- חדשים שזוהו בריצה: ${added}\n- בתור חדשים: ${state.fresh.length}\n- בתור ישנים: ${state.backlog.length}\n- נשלחו ב-24 שעות: ${sentInLast24h(state)}/${cfg.maxPerDay}`);

  if (cfg.dryRun) {
    summary('\nDRY_RUN: לא נשלח כלום לטיק טוק.');
    saveState(state);
    return;
  }

  const next = pickNext(state, cfg);
  if (!next) {
    summary('\nאין מה לשלוח כרגע (התור ריק או שהמכסה היומית מלאה).');
    saveState(state);
    return;
  }

  const tokens = await refreshAccessToken(cfg.tiktok);
  if (tokens.refreshToken !== cfg.tiktok.refreshToken) writeFileSync('.new_refresh_token', tokens.refreshToken);

  let sentThisRun = 0;
  for (let pick = next; pick && sentThisRun < cfg.maxPerRun; pick = pickNext(state, cfg)) {
    const { source, item } = pick;
    const queue = state[source];
    const file = join(tmpdir(), `${item.id}.mp4`);

    try {
      const meta = await fetchMeta(item.id);
      if (cfg.maxDurationSec && meta.duration && meta.duration > cfg.maxDurationSec) {
        queue.shift();
        state.skipped.push({ id: item.id, reason: `duration ${meta.duration}s`, at: new Date().toISOString() });
        summary(`\nדילגתי על ${item.id}: ארוך מדי (${meta.duration} שניות).`);
        continue;
      }

      await download(item.id, file);
      const publishId = await uploadDraft(tokens.accessToken, file);
      await waitForInbox(tokens.accessToken, publishId);

      queue.shift();
      delete state.attempts[item.id];
      state.sent.push({ id: item.id, kind: item.kind, title: meta.title, source, at: new Date().toISOString(), publishId });
      sentThisRun++;

      summary(`\n## נשלח לטיוטות בטיק טוק (${source === 'fresh' ? 'חדש' : 'ישן'})\nhttps://youtu.be/${item.id}\n\nכיתוב להעתקה:\n\`\`\`\n${captionFor(meta)}\n\`\`\``);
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

  saveState(state);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
