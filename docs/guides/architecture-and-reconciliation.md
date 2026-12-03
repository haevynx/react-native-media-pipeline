# Architecture & Startup Reconciliation

## Why a Hybrid Architecture?

Most React Native upload solutions fall into two extremes:

1. **Pure JS queues (`fetch` + `AsyncStorage`)**: freeze as soon as the app backgrounds, lose track of in-flight uploads on process death, and lack true OS background networking.
2. **Monolithic native engines**: duplicate queue/retry/business logic across Swift and Kotlin, making custom JS auth callbacks (`resolveRequest`) and pluggable transports painful.

`react-native-media-pipeline` uses a **Hybrid Architecture**:

- **`@rn-media-pipeline/core`** (pure TypeScript, zero RN imports) owns the canonical 10-state job machine, bounded upload & preparation concurrency, retry backoff with `Retry-After`, redaction, and startup reconciler.
- **`react-native-media-pipeline`** (Swift & Kotlin TurboModule) owns **OS-native SQLite** (`sqlite3` / `SQLiteOpenHelper` in WAL mode) and **OS-native transfers** (`URLSession` / `HttpURLConnection` + `WorkManager`).

Because SQLite lives in the native layer, iOS `URLSessionTaskDelegate` and Android `MediaUploadWorker` write terminal transfer outcomes directly into SQLite even when the JavaScript runtime is suspended or terminated.

## Startup Reconciliation (Cases A–E)

When the app launches and calls `await pipeline.initialize()`, the reconciler compares persisted `media_jobs` and `media_transfers` against live OS tasks for that `pipelineId`:

- **Case A (Completed while JS was dead):** Job is `uploading`, native transfer recorded `completed` → runs `verifyResponse` (if configured) using persisted safe headers/body, cleans up `workingUri`, transitions to `completed`.
- **Case B (Failed while JS was dead):** Job is `uploading`, native transfer recorded `failed` → classifies error, schedules `retry_wait` or marks `failed`.
- **Case C (Still running in OS):** Job is `uploading`, live OS task still active → re-attaches JS progress/state listeners without duplicating the upload.
- **Case D (Stale job / force-quit / process crash):** Job is `uploading` or `preparing`, no live OS task and no terminal transfer row → records `NATIVE_TASK_NOT_FOUND` and applies retry policy.
- **Case E (Orphaned native task):** Live OS task exists for this `pipelineId` with no matching local job → cancels the orphan without touching any other `pipelineId`.

## Security Invariants

1. **Zero secret persistence:** `Authorization` headers, cookies, and short-lived presigned URLs are resolved fresh via `resolveRequest(job)` and never stored in SQLite or Android `WorkManager` `Data`.
2. **Android `0600` ephemeral handoff:** Background WorkManager tasks pass ephemeral request headers via an owner-only (`0600`) internal file that is deleted immediately upon worker start or cancellation.
3. **Automatic redaction:** `Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, and URL query strings (`?X-Amz-Signature=...`) are stripped from error messages, captured response headers, and diagnostic exports.
