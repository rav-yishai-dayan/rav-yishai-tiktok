// Uploads a shiur to the rav's Torah Bank on kolhalashon.com by driving the site like a browser.
// Kol HaLashon has no public API, so this follows the site's own screens. If they change the site,
// the screenshots in the run's "kh-debug" artifact show where it stopped.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LOGIN_URL = 'https://www.kolhalashon.com/he/login';
const BANK_URL = 'https://www.kolhalashon.com/ToraBank/ToraBankRavs/ToraBankFolderExplorer.aspx?English=true';
const DEBUG_DIR = process.env.KH_DEBUG_DIR || 'kh-debug';

async function shot(page, name) {
  mkdirSync(DEBUG_DIR, { recursive: true });
  await page.screenshot({ path: join(DEBUG_DIR, `${Date.now()}-${name}.png`), fullPage: true }).catch(() => {});
}

/** Field names, labels and buttons of every form on the page and in its frames, for building selectors. */
async function dumpForms(page, name) {
  mkdirSync(DEBUG_DIR, { recursive: true });
  const frames = page.frames();
  const out = [];
  for (const f of frames) {
    const fields = await f
      .evaluate(() =>
        [...document.querySelectorAll('input, select, textarea, button, a[onclick]')]
          .filter((e) => e.type !== 'hidden')
          .map((e) => ({
            tag: e.tagName,
            type: e.type || '',
            name: e.name || '',
            id: e.id || '',
            text: (e.value || e.textContent || '').trim().slice(0, 60),
            label: (e.labels && e.labels[0]?.innerText.trim()) || '',
            visible: !!(e.offsetWidth || e.offsetHeight),
          })),
      )
      .catch(() => []);
    out.push({ frame: f.url(), fields });
  }
  writeFileSync(join(DEBUG_DIR, `${name}.json`), JSON.stringify(out, null, 2));
}

async function login(page, { user, password: password_ }) {
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // The sign-in page may open in Hebrew or English, so find the boxes by type, not by label:
  // the password box, and the visible text box right before it (the user code).
  const password = page.locator('input[type=password]:visible').first();
  await password.waitFor({ timeout: 60000 }).catch(async () => {
    await shot(page, 'login-page');
    await dumpForms(page, 'login-page');
    // Say what the page actually shows, so the run report explains the failure.
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
    const inputs = await page
      .locator('input, button')
      .evaluateAll((els) => els.slice(0, 25).map((e) => `${e.tagName}:${e.type || ''}:${e.name || e.id || ''}:${(e.placeholder || e.textContent || '').trim().slice(0, 20)}${e.offsetWidth ? '' : '(hidden)'}`))
      .catch(() => []);
    throw new Error(`no password box on ${page.url()} | title: ${await page.title()} | text: ${text} | fields: ${inputs.join(', ')}`);
  });
  const userBox = password.locator('xpath=preceding::input[not(@type="hidden") and not(@type="checkbox")][1]');
  await userBox.fill(user);
  await password.fill(password_);
  await password.press('Enter');
  await page.waitForURL(/personalArea|home/i, { timeout: 30000 }).catch(() => {});
  await page.goto(BANK_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const inBank = await page.getByText('Upload New Shiur').first().waitFor({ timeout: 45000 }).then(() => true, () => false);
  if (!inBank) {
    await shot(page, 'login-failed');
    throw new Error('Kol HaLashon: sign-in did not reach the Torah Bank (see kh-debug screenshots)');
  }
}

async function openUploadForm(page, folder) {
  // The folder tree on the left; the folder names are the ones in the rav's Torah Bank.
  await page.getByText(folder, { exact: true }).first().click();
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.getByText('Upload New Shiur', { exact: true }).first().click();
  await page.getByText('Recorded File', { exact: true }).first().click();
  await page.getByText('Shiur Title in Hebrew').first().waitFor({ timeout: 20000 });
}

export async function createKolHalashon(cfg) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'he-IL', viewport: { width: 1400, height: 1000 } });
  let loggedIn = false;

  const ensureLogin = async () => {
    if (!loggedIn) {
      await login(page, cfg);
      loggedIn = true;
    }
  };

  return {
    /** Signs in, opens the upload form for each folder and records it, without submitting anything. */
    async probe() {
      try {
        await ensureLogin();
        await shot(page, 'bank');
        await dumpForms(page, 'bank');
        for (const [kind, folder] of Object.entries(cfg.folders)) {
          await page.goto(BANK_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
          try {
            await openUploadForm(page, folder);
            await shot(page, `form-${kind}`);
            await dumpForms(page, `form-${kind}`);
          } catch (err) {
            await shot(page, `form-${kind}-failed`);
            console.log(`probe ${kind} (${folder}): ${err.message}`);
          }
        }
      } catch (err) {
        await shot(page, 'probe-failed');
        throw err;
      }
    },

    /** Uploads one file into the folder for its kind. */
    async upload(file, { kind, title }) {
      const folder = cfg.folders[kind];
      if (!folder) throw new Error(`Kol HaLashon: no folder for kind "${kind}"`);
      try {
        await ensureLogin();
        await page.goto(BANK_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await openUploadForm(page, folder);

        const field = (label) => page.locator(`xpath=//*[normalize-space()="${label}"]/following::input[1]`).first();
        await field('Shiur Title in Hebrew:').fill(title);
        if (!cfg.notify) await page.locator('xpath=//*[contains(normalize-space(),"without")]/following::input[@type="checkbox"][1]').first().check();

        await page.getByText(/continue to upload file/i).first().click();
        const input = page.locator('input[type=file]').first();
        await input.waitFor({ state: 'attached', timeout: 30000 });
        await input.setInputFiles(file);

        // The site converts the video after upload; wait for its confirmation or for the dialog to close.
        await page
          .getByText(/uploaded successfully|הועלה בהצלחה|העלאה הושלמה|upload completed/i)
          .first()
          .waitFor({ timeout: 15 * 60 * 1000 });
        await shot(page, 'uploaded');
      } catch (err) {
        await shot(page, 'upload-failed');
        await dumpForms(page, 'upload-failed');
        throw err;
      }
    },

    /** True when a shiur with this exact title is listed in the folder for its kind. */
    async has({ kind, title }) {
      await ensureLogin();
      await page.goto(BANK_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.getByText(cfg.folders[kind], { exact: true }).first().click();
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      return (await page.getByText(title, { exact: true }).count()) > 0;
    },

    close: () => browser.close(),
  };
}
