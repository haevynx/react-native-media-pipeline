# Launch Announcement Kit

Ready-to-paste launch copy for **Reddit (`r/reactnative`)**, **X (Twitter)**, **Expo Discord / Reactiflux**, and **Dev.to / Show HN**.

- **Live Docs & Interactive Explorer:** https://haevynx.github.io/react-native-media-pipeline/
- **GitHub Repository:** https://github.com/haevynx/react-native-media-pipeline
- **npm Package:** https://www.npmjs.com/package/react-native-media-pipeline
- **Social Preview Image:** `apps/docs/og-image.jpg` (1200×630 — attach to X/Twitter, Reddit, LinkedIn, or Dev.to cover)

---

## 1. Reddit (`r/reactnative`)

**Title:**
`I built react-native-media-pipeline — a New Architecture, native SQLite-backed media upload queue for React Native & Expo`

**Body:**

```markdown
Uploading photos and files reliably in React Native usually means stitching together 3–4 separate libraries (`react-native-blob-util`, unmaintained forks of `react-native-background-upload`, a SQLite driver, custom retry loops, and manual crash recovery).

I built **`react-native-media-pipeline`** to give React Native (≥ 0.76 New Architecture) & Expo (SDK ≥ 52 Dev Builds) teams one cohesive, TypeScript-first upload pipeline:

- **1-package install, zero SQLite peer-dep conflicts:** Uses OS-bundled `sqlite3` (iOS) and `SQLiteOpenHelper` (Android, API 24–35) in WAL mode directly inside a Swift/Kotlin TurboModule — no conflicts with `expo-sqlite` or `op-sqlite`.
- **Deterministic 10-state machine & Startup Reconciliation (Cases A–E):** Native delegates write terminal outcomes directly into SQLite even if JS is suspended or terminated; `await pipeline.initialize()` reconciles completed, failed, still-running, stale, and orphaned OS tasks on relaunch.
- **OS Background Transfers (with honest OS limits):** iOS `URLSessionConfiguration.background` + Android `WorkManager` / Foreground Service (`DATA_SYNC`), with transparent docs explaining user force-quit / Force Stop realities instead of making impossible promises.
- **Security by default:** Dynamic `resolveRequest(job)` callback so Bearer tokens and short-lived S3 presigned URLs are **never** persisted to SQLite or WorkManager `Data`.
- **React Hooks built in:** `usePipelineQueue(pipeline)` and `useUploadJob(pipeline, jobId)` powered by `useSyncExternalStore`.
- **Optional zero-bloat adapters:**
  - `@rn-media-pipeline/processor-image` (OS-native `ImageIO` / `BitmapFactory` downsampling + EXIF GPS stripping)
  - `@rn-media-pipeline/transport-s3` (presigned PUT/POST + ≥ 5 MiB multipart coordinator)
  - `@rn-media-pipeline/devtools` (bounded ring buffer + redacted diagnostics snapshots)

**Interactive Docs & State Machine Explorer:** https://haevynx.github.io/react-native-media-pipeline/
**GitHub (MIT, 115 automated tests across TS, Swift XCTest & Kotlin JUnit/Robolectric):** https://github.com/haevynx/react-native-media-pipeline
**npm (published with npm Provenance):** `npm install react-native-media-pipeline`

Would love feedback from anyone dealing with flaky mobile networks, background uploads, or S3 presigned pipelines in production!
```

---

## 2. X / Twitter Thread (attach `apps/docs/og-image.jpg` to Tweet 1)

**Tweet 1/4:**

```text
Uploading media reliably in React Native shouldn't require gluing together 4 libraries and praying the app doesn't get killed in the background.

Meet react-native-media-pipeline — a New Architecture (TurboModule) upload pipeline for React Native & Expo.

Interactive docs: https://haevynx.github.io/react-native-media-pipeline/
```

**Tweet 2/4:**

```text
What makes it different?

• Built-in OS SQLite WAL (0 extra SQLite peer deps — zero conflicts with expo-sqlite / op-sqlite)
• iOS URLSession background + Android WorkManager / Foreground Service
• Deterministic 10-state machine + Startup Reconciliation (Cases A–E) on app relaunch
```

**Tweet 3/4:**

```text
Security & modularity by default:

• Zero secrets in SQLite — resolveRequest(job) fetches fresh tokens/presigned URLs right before each attempt
• Optional OS-native Image processor (ImageIO / BitmapFactory + EXIF GPS strip)
• S3/R2/MinIO presigned PUT/POST & multipart
• React hooks: usePipelineQueue & useUploadJob
```

**Tweet 4/4:**

```text
All 5 packages are live on npm with Provenance (v0.4.0-beta.3), MIT licensed, and backed by 115 automated tests across TypeScript, Swift XCTest, and Android Kotlin (API 24 & 34).

npm install react-native-media-pipeline

GitHub: https://github.com/haevynx/react-native-media-pipeline
Feedback & PRs welcome!
```

---

## 3. Expo Discord (`#show-and-tell`) & Reactiflux (`#react-native`)

```markdown
Hey everyone! Sharing **`react-native-media-pipeline`** (`v0.4.0-beta.3`), an open-source New Architecture (TurboModule) media upload pipeline for React Native (≥ 0.76) & Expo Dev Builds (SDK ≥ 52):

- **Zero SQLite peer-dep conflicts:** Built-in OS SQLite WAL inside Swift/Kotlin
- **Expo Config Plugin:** 1-line CNG wiring for iOS `AppDelegate` background sessions + Android Foreground Service permissions
- **Crash & restart reconciliation (Cases A–E):** Native delegates write outcomes to SQLite even while JS is dead
- **Zero secret persistence:** Dynamic `resolveRequest()` + automatic header/query redaction
- **Optional adapters:** OS-native image downsampling/EXIF GPS stripping, S3 presigned/multipart, and redacted DevTools

Interactive Docs & State Machine Explorer: https://haevynx.github.io/react-native-media-pipeline/
Repo (MIT, 115 TS/Swift/Kotlin tests): https://github.com/haevynx/react-native-media-pipeline
```

---

## 4. Show HN / Dev.to Title & Intro

**Show HN Title:**
`Show HN: react-native-media-pipeline – Crash-resilient, SQLite-backed media uploads for React Native`

**Dev.to Tags:** `reactnative`, `expo`, `typescript`, `opensource`
