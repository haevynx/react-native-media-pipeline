# Roadmap

Versions are milestone targets, not calendar promises.

- **v0.1 Alpha (Complete on `main`):** Monorepo, pure-TS `@rn-media-pipeline/core` (state machine, bounded concurrency, retry backoff, startup reconciliation), `react-native-media-pipeline` TurboModule (iOS Swift `sqlite3` + `URLSession`, Android Kotlin `SQLiteOpenHelper` + streaming HTTP), Expo Config Plugin, `@rn-media-pipeline/testing`, CI.
- **v0.2 Alpha (Complete on `main`):** `prepareConcurrency`, retry re-preparation on missing working file, `storage_recovered` forwarding, and `@rn-media-pipeline/processor-image` (OS-native iOS `ImageIO` & Android `BitmapFactory`/`ExifInterface` validation, resize, compression, EXIF strip).
- **v0.3 Beta (Complete on `main`):** True OS background transfers (iOS `URLSessionConfiguration.background` + `MediaPipelineBackgroundHandler`, Android `WorkManager` + Foreground Service notification + `0600` ephemeral secret handoff) and honest platform documentation.
- **v0.4 Beta (Complete on `main`):** `@rn-media-pipeline/transport-s3` (presigned PUT/POST + multipart coordinator), `@rn-media-pipeline/devtools` (redacted local diagnostics), Changesets config, manual-approval provenance release workflow, and contributor templates.
- **v0.8 RC (Next):** Physical iOS & Android device matrix validation, reproducible memory/throughput benchmarks, API surface review, and initial beta npm release.
- **v1.0 Stable:** Frozen public API, security audit, migration guides, and community-tested stability.
