# Launch Announcement Draft (r/reactnative, X/Twitter, Expo Discord)

> Use this draft after verifying the beta build on physical iOS and Android devices and publishing the first beta tag to npm.

---

### Title

**I built `react-native-media-pipeline` — a New Architecture, native SQLite-backed media upload queue for React Native & Expo**

### Body

Uploading photos and documents reliably in React Native usually means gluing together 3–4 separate libraries (`react-native-blob-util`, unmaintained forks of `react-native-background-upload`, a SQLite driver, custom retry loops, and manual crash recovery).

I built **`react-native-media-pipeline`** to give React Native & Expo teams one cohesive, TypeScript-first upload pipeline:

- **1-package install, zero SQLite peer-dep conflicts:** Uses OS-bundled `sqlite3` (iOS) and `SQLiteOpenHelper` (Android) directly inside a New Architecture TurboModule.
- **Expo Config Plugin first-class:** Supports Bare RN (≥ 0.76) and Expo Dev Builds (SDK ≥ 52).
- **Deterministic state machine & startup reconciliation:** Native delegates write terminal outcomes directly into SQLite even if JS is suspended; `pipeline.initialize()` reconciles completed, failed, still-running, stale, and orphaned OS tasks on relaunch.
- **OS Background Transfers (with honest OS limits):** iOS `URLSessionConfiguration.background` + Android `WorkManager` / Foreground Service — and clear docs explaining force-quit/force-stop realities instead of making impossible promises.
- **Security by default:** Dynamic `resolveRequest(job)` callback so Bearer tokens and short-lived S3 presigned URLs are never persisted to SQLite or leaked in logs.
- **Optional zero-bloat adapters:** `@rn-media-pipeline/processor-image` (OS-native `ImageIO` / `BitmapFactory` downsampling + EXIF GPS stripping), `@rn-media-pipeline/transport-s3` (presigned PUT/POST + multipart), and `@rn-media-pipeline/devtools` (redacted local diagnostics).

Repo (MIT, 111 automated tests across TypeScript, Swift XCTest & Android JUnit/Robolectric):
https://github.com/haevynx/react-native-media-pipeline

Looking for early beta testers and contributors — feedback, bug reports, and PRs are very welcome!
