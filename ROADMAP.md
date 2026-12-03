# Roadmap

Versions are milestone targets, not calendar promises.

- **v0.1 Alpha (Complete on `main`):** Monorepo, pure-TS `@rn-media-pipeline/core` (10-state machine, bounded concurrency, retry backoff, startup reconciliation), `react-native-media-pipeline` TurboModule (iOS Swift `sqlite3` + `URLSession`, Android Kotlin `SQLiteOpenHelper` + streaming HTTP), Expo Config Plugin, `@rn-media-pipeline/testing`, CI.
- **v0.2 Alpha (Complete on `main`):** `prepareConcurrency`, retry re-preparation on missing working file, `storage_recovered` forwarding, and `@rn-media-pipeline/processor-image` (OS-native iOS `ImageIO` & Android `BitmapFactory`/`ExifInterface` validation, resize, compression, EXIF strip).
- **v0.3 Beta (Complete on `main`):** True OS background transfers (iOS `URLSessionConfiguration.background` + `MediaPipelineBackgroundHandler`, Android `WorkManager` + Foreground Service notification + `0600` ephemeral secret handoff) and honest platform documentation.
- **v0.4 Beta (Published to npm):** `@rn-media-pipeline/transport-s3` (presigned PUT/POST + single-run multipart coordinator), `@rn-media-pipeline/devtools` (redacted local diagnostics), manual-approval npm Provenance release workflow, and contributor templates.
- **v0.5 Beta (Current on `main`):** React Hooks (`usePipelineQueue`, `useUploadJob`), `@rn-media-pipeline/transport-tus` (tus.io 1.0.0 resumable chunked upload coordinator), configurable S3 response & SHA-256 checksum verification (`createS3ResponseVerifier`), API & documentation alignment, and bilingual interactive Docs site.
- **v0.6 Beta (In Progress on `main`):** Durable resumable S3 multipart sessions via pluggable `S3MultipartSessionStore` (preserving `uploadId` and completed part ETags across restarts + explicit `abortSession`), plus full Expo CNG & Bare React Native build/integration test matrix in CI.
- **v0.8 RC:** Physical iOS & Android device matrix validation (background relaunch, Android WorkManager OEM behavior, SQLite concurrent write stress testing, peak RAM/EXIF benchmarks), and API freeze review.
- **v1.0 Stable:** Frozen public API, security audit, migration guides, and community-tested production stability.
