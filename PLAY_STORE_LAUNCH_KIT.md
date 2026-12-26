# Daynoura — Android Limited Distribution & Google Play Store Launch Kit

Complete step-by-step guide to package **Daynoura** (`https://daynoura.vercel.app/`) with Android package ID **`app.daynoura.planner`** for **Android Developer Console Limited Distribution** now, while staying 100% compatible with future **public Google Play Store** publishing.

> **Important Status Note:** Android full-screen Trusted Web Activity (TWA) mode (hiding Chrome's URL bar) is **not** active until you generate a signed AAB, obtain the real SHA-256 signing certificate fingerprint, create `public/.well-known/assetlinks.json`, deploy it, and verify HTTP `200` without redirect.

---

## 1. Security & Data Preservation Rules

- **Keep Supabase secrets out of frontend code:** Never place `SUPABASE_SERVICE_ROLE_KEY` or `sb_secret_` keys inside `src/`, `public/`, `index.html`, or client env vars (`VITE_*`). Only the public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` belong in the frontend; Row Level Security (RLS) enforces per-user access.
- **No schema or storage changes:** Existing `GlowPlanner.v2`, `glow-planner-offline` IndexedDB, and Supabase tables/RLS remain unchanged.
- **Static shell SW only:** `public/sw.js` caches static shell assets (`manifest.webmanifest`, icons, fonts, HTML/CSS/JS) and never caches Supabase API responses, auth tokens, or user data.

---

## 2. Manifest, Icons & Live Pre-Check URLs

Deploy the latest build to `https://daynoura.vercel.app/` and confirm each URL loads directly (`HTTP 200`):

- **Manifest:** `https://daynoura.vercel.app/manifest.webmanifest`
- **192×192 Icon:** `https://daynoura.vercel.app/icons/daynoura-192.png`
- **512×512 Icon:** `https://daynoura.vercel.app/icons/daynoura-512.png`
- **Apple Touch Icon:** `https://daynoura.vercel.app/apple-touch-icon.png`
- **Feature Graphic:** `https://daynoura.vercel.app/play-store-feature-1024x500.png`
- **Privacy Policy:** `https://daynoura.vercel.app/privacy`
- **Terms of Service:** `https://daynoura.vercel.app/terms`
- **Account Deletion:** `https://daynoura.vercel.app/delete-account`

*(Remember to replace `support@daynoura.app` in `public/privacy/index.html`, `public/terms/index.html`, and `public/delete-account/index.html` with your monitored support email before submission.)*

---

## 3. Generate a Signed AAB Using PWABuilder (Target API 36)

1. Open [pwabuilder.com](https://www.pwabuilder.com/) and enter `https://daynoura.vercel.app/`.
2. Wait for the PWA manifest & service worker verification to pass, then select **Package for stores → Android → Generate Package**.
3. Configure the Android package options:
   - **Package ID:** `app.daynoura.planner`
   - **App name:** `Daynoura`
   - **Launcher name:** `Daynoura`
   - **Display mode:** `standalone`
   - **Orientation:** `portrait-primary`
   - **Target SDK / API level:** **`36` (Android 16)** *(mandatory for new Google Play submissions and Limited Distribution compliance)*
   - **Version code / name:** Start with **`versionCode: 1`**, **`versionName: "1.0.0"`** *(see Section 7 for upgrade rules)*.
   - **Signing key:** Choose **Create new** (or upload an existing `.keystore`).
4. Download the generated zip bundle. Immediately back up your `.keystore` file, alias, and passwords in **two separate secure locations**.

*(CLI alternative using Bubblewrap: `npm i -g @bubblewrap/cli && bubblewrap init --manifest https://daynoura.vercel.app/manifest.webmanifest && bubblewrap build` with package ID `app.daynoura.planner` and `targetSdkVersion` `36`.)*

---

## 4. Limited Distribution Setup & SHA-256 Fingerprint

### Step A: Copy Your Signing Certificate SHA-256 Fingerprint
- **From PWABuilder output:** Open `assetlinks.json` or `signing-key-info.txt` included in your downloaded PWABuilder zip and copy the uppercase colon-separated `sha256_cert_fingerprints` string (format: `AA:BB:CC:...`).
- **Or inspect your keystore directly:**
  ```bash
  keytool -list -v -keystore android.keystore -alias android
  ```
  Copy the **SHA256** line under *Certificate fingerprints*.

### Step B: Create `public/.well-known/assetlinks.json`
1. Copy `public/.well-known/assetlinks.template.json` to **`public/.well-known/assetlinks.json`** (do **not** commit a placeholder/fake fingerprint into `assetlinks.json` before you have your real key).
2. Replace `ADD_REAL_SIGNING_CERTIFICATE_SHA256_AFTER_PWABUILDER_OR_BUBBLEWRAP` with your real SHA-256 fingerprint:
   ```json
   [
     {
       "relation": ["delegate_permission/common.handle_all_urls"],
       "target": {
         "namespace": "android_app",
         "package_name": "app.daynoura.planner",
         "sha256_cert_fingerprints": [
           "YOUR:REAL:SHA256:FINGERPRINT:HERE"
         ]
       }
     }
   ]
   ```
3. Redeploy to `https://daynoura.vercel.app/`.

### Step C: Verify `assetlinks.json` Returns HTTP 200 Without Redirect
Run from a terminal (or check Chrome DevTools Network tab):
```bash
curl -i https://daynoura.vercel.app/.well-known/assetlinks.json
```
Confirm **all three**:
1. Status is **`HTTP/2 200`** (no `301`, `302`, `307`, or `308` redirect!).
2. `content-type` is **`application/json`**.
3. The JSON body matches your `app.daynoura.planner` package name and real SHA-256 fingerprint.

---

## 5. Install & Test the Android Package

1. **Limited Distribution upload:** In Android Developer Console / Google Play Console, create the app with package ID `app.daynoura.planner`, upload your signed `.aab` to **Internal testing** or **Closed testing (Limited Distribution)**, and add your tester Google accounts.
2. **Or local APK sideload test (PWABuilder zip includes an `.apk` for direct device testing):**
   ```bash
   adb install -r Daynoura.apk
   ```
3. Verify on an Android device:
   - Opens straight into Daynoura without Chrome's URL bar *(once real `assetlinks.json` is live and verified)*.
   - Back button closes modals/drawer and steps back to Today before exiting.
   - Offline mode loads the planner shell, saves local habits/notes/sleep/library data, and syncs on reconnect when signed in.

---

## 6. Future Google Play Store Migration & Play App Signing

When you move from **Limited Distribution** to **public Google Play Store**:

1. **Keep the exact same package ID (`app.daynoura.planner`) and upload keystore** so existing testers upgrade seamlessly without losing app data.
2. **CRITICAL — Add Play App Signing SHA-256 fingerprint:**
   - Google Play re-signs `.aab` uploads with a **Play App Signing key** managed by Google.
   - In Google Play Console, open **Test and release → Setup → App signing** (or **App integrity**).
   - Copy the **App signing key certificate → SHA-256 certificate fingerprint**.
   - **Keep both** (or add the Play App Signing SHA-256 alongside your upload key SHA-256) inside `sha256_cert_fingerprints` in `public/.well-known/assetlinks.json` and redeploy:
     ```json
     "sha256_cert_fingerprints": [
       "YOUR_LOCAL_UPLOAD_KEY_SHA256",
       "YOUR_GOOGLE_PLAY_APP_SIGNING_KEY_SHA256"
     ]
     ```
   - Without Google Play's App Signing SHA-256 in `assetlinks.json`, Play Store installs will show Chrome's URL bar at the top!
3. **Personal Developer Account Closed Testing Rule:** If using a personal developer account created after Nov 2023, run a closed test with at least **12 testers opted in for 14 continuous days** (invite 15–18 to stay safe) before submitting the **Production Access Questionnaire**.

---

## 7. `versionCode` / `versionName` Strategy

Because Daynoura uses a TWA wrapper around `https://daynoura.vercel.app/`:
- **Web UI, feature, and bugfix updates** deploy instantly via Vercel — you usually do **not** need a new `.aab` build.
- **Native wrapper / manifest / Target API updates** (such as updating Android `targetSdkVersion` to `36`+, changing icons/splash config, or adding new Android shortcuts) require uploading a new `.aab`:
  - **`versionCode`:** Strictly increasing positive integer every `.aab` upload (`1`, `2`, `3`, `4`...). Play Console rejects duplicate or lower `versionCode` numbers.
  - **`versionName`:** Human-readable semantic version (`1.0.0` initial Limited Distribution → `1.0.1` minor Android wrapper fix → `1.1.0` new native/PWA shortcut release → `2.0.0` major milestone).

---

## 8. Store Listing & Policy Answers Sheet (Play Console)

- **App Title (28 / 30 chars):** `Daynoura: Habit & Daily Plan`
- **Short Description (76 / 80 chars):** `Calm daily planner for habits, sleep, water, reading shelf, moods & journal.`
- **Category:** Productivity · **Pricing:** Free (no ads, no in-app purchases)
- **Full Description:**
  ```text
  Daynoura is a calm, offline-first daily planner built to bring light to your daily rhythm—without ads, clutter, or subscriptions.

  Organize your day, build steady habits, unwind at night, and keep your thoughts safe inside a soothing illustrated space that works offline and syncs privately when you sign in.

  KEY FEATURES
  • Animated Daily Hero & Scenes — Choose peaceful day, sunset, and night scenes that brighten as you complete your daily rhythm.
  • Smart Habits — Quick check-offs, built-in timers, and direct shortcuts to water, sleep, breathing, reading, and journaling.
  • Reading Library & Notes — Keep a cozy two-tier bookshelf, log reading progress in an open-book spread, write daily journal entries, and organize standalone notebook notes.
  • Sleep Moon Arc & Breathe — Drag the moon to log sleep hours, track weekly trends, and wind down with guided breathing.
  • Mood, Energy & Reflections — Check in with gentle mood faces, track energy separately, and note three good things each day.
  • Calendar, Goals & Planning — Plan across Today, Week, Month, Year, Daily Plan, Tasks, Dreams, Goals, Meals, Workouts, and Groceries.

  PRIVATE, OFFLINE-FIRST & AD-FREE
  • Works completely offline without requiring an account.
  • Optional cloud sync protected by encrypted transit and strict per-account isolation.
  • Export a complete JSON backup or permanently delete your account and data anytime.
  • Zero ads, zero data selling, zero unnecessary device permissions.
  ```

| Play Console Section | Answer / URL |
| :--- | :--- |
| **Privacy Policy URL** | `https://daynoura.vercel.app/privacy` |
| **Account Deletion URL** | `https://daynoura.vercel.app/delete-account` |
| **Ads** | No, my app does not contain ads |
| **App Access** | Core planner works offline without sign-in; provide 1 demo email/password for testing optional cloud sync |
| **Content Rating (IARC)** | Productivity utility, no ads/violence/UGC → Everyone / PEGI 3 |
| **Target Audience** | **13+** |
| **Health Apps** | Personal habit, sleep, and mood reflection journal only — **not** medical advice or diagnosis |
| **Data Safety — Collected** | Optional (signed-in accounts only): Email, Name (optional), User ID, User content (planner entries synced for app functionality) |
| **Data Safety — Shared** | **No** |
| **Data Safety — Encrypted & Deletable** | **Yes** (HTTPS/TLS in transit; delete in-app under Settings → Account or at `/delete-account`) |
