# הבוט של הרב ישי: מיוטיוב לטיק טוק

כל 30 דקות הבוט בודק את ערוץ היוטיוב. כל סרטון חדש נשלח לטיק טוק **כטיוטה**, ומי שמחובר לחשבון בטלפון לוחץ "פרסם".

- **סדר העדיפויות:** סרטונים חדשים יוצאים קודם. החומר הישן יוצא רק כשנשאר מקום במכסה.
- **המכסה:** עד 5 סרטונים ב-24 שעות. מתוכם 2 שמורים תמיד לסרטונים חדשים, כך שהחומר הישן מקבל עד 3 ביום.
- **עלות:** אין. הבוט רץ על GitHub Actions, ואין צורך במחשב דולק.

---

## הקמה, פעם אחת (כ-30 דקות, מהמחשב שלך)

### 1. מאגר ב-GitHub
1. ✅ **בוצע:** המאגר הציבורי `rav-yishai-tiktok` נפתח בארגון `rav-yishai-dayan`.
2. ✅ **בוצע:** כל הקבצים הועלו למאגר.
3. עבור ל-**Settings → Pages**. ב-Source בחר **Deploy from a branch**, ואז `main` ו-`/docs`. לחץ Save.
4. אחרי דקה הכתובות האלה יעבדו:
   - אתר: `https://rav-yishai-dayan.github.io/rav-yishai-tiktok/`
   - מדיניות פרטיות: `.../privacy.html`
   - תנאי שימוש: `.../terms.html`
   - כתובת החזרה (Redirect): `https://rav-yishai-dayan.github.io/rav-yishai-tiktok/callback.html`

### 2. אפליקציה בטיק טוק
1. היכנס ל-developers.tiktok.com, ואז **Manage apps → Connect an app**.
2. מלא את הפרטים: שם, אייקון, תיאור, ואת הכתובות של האתר, הפרטיות ותנאי השימוש מסעיף 1.
3. הוסף את המוצר **Login Kit**. ב-Redirect URI הכנס את כתובת ה-callback.
4. הוסף את המוצר **Content Posting API**. **אל** תפעיל Direct Post, כי אנחנו צריכים רק Upload.
5. ב-Scopes סמן `user.info.basic` ו-`video.upload`.
6. **Sandbox, כדי לבדוק מיד:** צור Sandbox והוסף ב-Target users את חשבון הטיק טוק של הרב. אחר כך שלח את האפליקציה לבדיקה (Submit for review).
7. העתק את ה-**Client key** ואת ה-**Client secret**. שים לב: ל-Sandbox יש מפתחות נפרדים.

### 3. חיבור החשבון של הרב (מהמחשב שלך)
בדפדפן, התחבר לטיק טוק עם החשבון של הרב. אחר כך, בתיקיית הפרויקט:

```bash
export TIKTOK_CLIENT_KEY=...
export TIKTOK_CLIENT_SECRET=...
export TIKTOK_REDIRECT_URI=https://rav-yishai-dayan.github.io/rav-yishai-tiktok/callback.html
node scripts/auth.js url
```
פתח את הקישור שמודפס ואשר. העמוד שנפתח יציג קוד. העתק אותו והרץ:
```bash
node scripts/auth.js code <הקוד>
```
הפקודה מדפיסה **refresh token**. שמור אותו לשלב הבא.

### 4. סודות ומשתנים ב-GitHub
עבור ל-**Settings → Secrets and variables → Actions**.

**Secrets:**
| שם | ערך |
|---|---|
| `TIKTOK_CLIENT_KEY` | מהשלב 2 |
| `TIKTOK_CLIENT_SECRET` | מהשלב 2 |
| `TIKTOK_REFRESH_TOKEN` | מהשלב 3 |
| `GH_PAT` | Fine-grained token למאגר הזה, עם הרשאת **Secrets: Read and write**. הבוט משתמש בו כדי לעדכן לבד את ה-token כשטיק טוק מחליפה אותו |
| `YT_COOKIES` | לא חובה. ראה "תקלות" למטה |

**Variables:**
| שם | ערך | ברירת מחדל |
|---|---|---|
| `YT_CHANNEL_URL` | קישור לערוץ, למשל `https://www.youtube.com/@...` | חובה |
| `CONTENT_TYPES` | `shorts` לשורטים בלבד, או `all` לכל הסרטונים | `shorts` |
| `BACKLOG_ORDER` | `oldest` מהישן לחדש, או `newest` | `oldest` |
| `MAX_PER_DAY` | כמה סרטונים לשלוח ב-24 שעות | `5` |
| `RESERVE_FOR_NEW` | כמה מקומות ביום שמורים לסרטונים חדשים | `2` |
| `MAX_DURATION_SEC` | לדלג על סרטונים ארוכים מזה. `0` אומר בלי הגבלה | `0` |
| `DRY_RUN` | `1` מריץ בדיקה בלי לשלוח כלום | ריק |

### 5. הרצה ראשונה
1. הגדר `DRY_RUN=1`. אחר כך עבור ל-**Actions → YouTube to TikTok drafts → Run workflow**.
2. פתח את הריצה. בסיכום תראה כמה סרטונים זוהו ונכנסו לתור.
3. אם הכול תקין, מחק את `DRY_RUN` והרץ שוב. אמורה להגיע טיוטה לטיק טוק.

---

## שימוש יומיומי
- הרב מעלה ליוטיוב כרגיל.
- תוך כחצי שעה מגיעה התראה בטלפון שמחובר לחשבון. פותחים את הטיוטה ולוחצים **פרסם**.
- **כיתוב:** טיק טוק לא מעבירה כותרת עם הטיוטה. את הכיתוב מוצאים בסיכום של כל ריצה ב-GitHub Actions, תחת "כיתוב להעתקה".

## תקלות
- **"Sign in to confirm you're not a bot":** יוטיוב חוסמת את השרתים של GitHub. הפתרון: לייצא עוגיות של חשבון גוגל **משני** (לא החשבון של הערוץ) עם תוסף "Get cookies.txt LOCALLY", ולשמור אותן בסוד `YT_COOKIES`.
- **`spam_risk_too_many_pending_share`:** יש יותר מדי טיוטות שלא פורסמו. פרסם את הטיוטות הממתינות, והבוט ימשיך לבד.
- **`invalid_grant` / token:** חזור על שלב 3 ועדכן את `TIKTOK_REFRESH_TOKEN`.
- **סרטון שנכשל 3 פעמים** עובר לרשימה `failed` בקובץ `state.json`, והבוט ממשיך לסרטון הבא.

## קבצים
- `src/index.js`: הריצה הראשית
- `src/youtube.js`: רשימת הסרטונים וההורדה (yt-dlp)
- `src/tiktok.js`: העלאה כטיוטה בחלקים ובדיקת סטטוס
- `src/state.js`: התורים, המכסה וסדר העדיפויות
- `state.json`: נוצר אוטומטית. מה נשלח, מה בתור ומה נכשל
- `scripts/auth.js`: חיבור חד-פעמי לטיק טוק
- `docs/`: עמודי האתר, הפרטיות, תנאי השימוש וה-callback
