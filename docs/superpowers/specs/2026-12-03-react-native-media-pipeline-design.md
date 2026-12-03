# React Native Media Pipeline — Design Specification

> **Date:** 2026-12-03  
> **Repository:** `/Users/tuyen/Workspace/react-native-media-pipeline`  
> **Primary npm package:** `react-native-media-pipeline` (internal workspace scope: `@media-pipeline/*`)  
> **License:** MIT  
> **Status:** Ready for Maintainer Approval (Builder Check Completed)

---

## 1. Intent & Why

**One-sentence vision:** One pipeline. Any media. Any backend. Reliable execution.

`react-native-media-pipeline` is a TypeScript-first, native-backed open-source toolkit for preparing, queueing, persisting, uploading, and recovering media jobs in React Native applications.

### Strategic Goal
Build a **flagship, production-grade open-source library** capable of achieving strong real-world adoption (high monthly npm downloads, dependent repositories, and external contributors) and qualifying for programs such as **Anthropic's Claude for Open Source** (which evaluates real ecosystem metrics such as ≥ 200k monthly downloads, ≥ 500 dependent repos / 100 dependent packages, or ≥ 20 unique external contributors with merged PRs).

To earn that level of trust and adoption, the library must optimize for:
1. **Zero-friction onboarding**: install one package, run a working upload queue in minutes on both Bare React Native and Expo Dev Builds.
2. **Honest, rock-solid reliability**: durable native SQLite state, deterministic state transitions, and startup reconciliation without making impossible OS background promises.
3. **Contributor-friendly architecture**: pure TypeScript core (fast Node unit tests, zero native build required to contribute to core logic) paired with clean, modern Swift and Kotlin TurboModules.

---

## 2. Ecosystem Positioning & Validated Gap

Current React Native media upload options leave a clear gap:
- **`react-native-background-upload`**: original repository is unmaintained; the community relies on fragmented forks with inconsistent New Architecture support.
- **`react-native-blob-util`**: solid low-level filesystem and HTTP primitive, but does not provide a durable multi-file job queue, retry classification, or native-task reconciliation.
- **`expo-file-system` + `expo-background-task`**: convenient for simple single-file uploads, but subject to strict iOS background throttling and lacks a persistent multi-file upload queue with crash/restart reconciliation.
- **`react-native-compressor` / `react-native-image-resizer`**: focused strictly on media transformation, not upload orchestration.

**Differentiator:** A cohesive, batteries-included orchestration pipeline with **React Native New Architecture (TurboModules)** + **Expo Config Plugin** first-class support, **native-owned SQLite durability**, and **pluggable TypeScript adapters** for custom backends, auth refresh, and processors.

---

## 3. Goals, Non-Goals, and Anti-Goals

### Goals
- **Unified job lifecycle**: explicit state machine from `queued` to `completed`/`failed`/`cancelled`.
- **Single-package DX**: `npm i react-native-media-pipeline` works out of the box with native SQLite persistence, native HTTP transfer, and Expo Config Plugin.
- **Durable recovery**: persist job intent before dispatching native work; update transfer outcomes natively even if the JS runtime is suspended/terminated; reconcile deterministically on app startup.
- **Bounded concurrency & smart retries**: configurable concurrency limit, error classification (retryable vs. permanent), exponential backoff with jitter, and `Retry-After` handling.
- **Backend-agnostic & secure**: dynamic request-signing / credential-refresh callback (`resolveRequest`) so Bearer tokens and short-lived presigned URLs are never stored in plaintext in SQLite or logs.
- **Extensible**: developers can swap storage, transport, or processor adapters via clean TypeScript interfaces.

### Non-Goals (v0.1 – v1.0)
- No hosted backend, SaaS dashboard, or proprietary cloud storage.
- No camera, media picker, or gallery UI components.
- No video transcoding suite in v1.0 (image processing is deferred to v0.2; video is post-v1.0 unless separately scoped).
- No generic offline-first database sync engine.
- No claim of guaranteed upload continuation after user **force-quit** (iOS) or **force-stop** (Android).
- No telemetry, analytics, or crash reporting uploaded by default.
- No fake `pause()` API that merely freezes UI events without true transport/OS pause support.

### Anti-Goals (Failure Modes to Actively Prevent)
- **High onboarding friction**: forcing developers to install and version-match 4 separate packages just to run a basic upload.
- **Secret leakage**: persisting `Authorization` headers, cookies, or signed URLs in SQLite or emitting them in logs/diagnostic exports.
- **Silent job loss or zombie jobs**: jobs stuck forever in `uploading` after an app crash or OS termination.
- **Unverified platform claims**: shipping documentation or README badges claiming iOS/Android background behavior that has not been verified on physical devices.

---

## 4. Constraints

- **React Native Runtime**: **New Architecture (TurboModules + Codegen) only**, targeting **React Native ≥ 0.76** and **Expo SDK ≥ 52 (Dev Builds / CNG)**. Legacy Old Architecture bridge is explicitly dropped to keep native Swift/Kotlin code clean and maintainable. *(Assistant call: RN ≥ 0.76 / Expo ≥ 52 chosen as baseline where New Architecture is default.)*
- **OS Baselines**: **iOS ≥ 15.1**, **Android `minSdk` ≥ 24 / `targetSdk` ≥ 35**. *(Assistant call: matches React Native 0.76+ standard baselines.)*
- **Core Independence**: `@media-pipeline/core` must **never** import `react-native`, native modules, SQLite drivers, S3 SDKs, or UI frameworks. It must run and pass all unit tests in plain Node.js.
- **Zero Extra Peer Dependencies for Persistence**: Native SQLite uses OS-bundled `sqlite3` (iOS) and `android.database.sqlite` (Android) directly inside the TurboModule — no `expo-sqlite`, `op-sqlite`, or `react-native-quick-sqlite` peer dependency conflicts.
- **No Employer Code**: Clean-room MIT implementation with zero proprietary code or assets.
- **No Premature Packages**: Only create packages in the monorepo when their milestone begins; no empty placeholder packages.

---

## 5. Approaches Considered & Selected Architecture

### Considered Approaches
1. **Approach 1 — Hybrid: TypeScript Core Orchestrator + Native SQLite & Transfer Engine (SELECTED)**
   - `@media-pipeline/core` (pure TS) owns the state machine, queue/concurrency scheduler, retry policy, error normalization, event emitter, and adapter contracts.
   - `react-native-media-pipeline` exposes a single TurboModule (`NativeMediaPipeline`) in Swift & Kotlin that owns (a) native SQLite persistence and (b) native HTTP/background transfers.
   - Native transfer delegates write terminal transfer outcomes directly into SQLite even when JS is suspended/terminated; JS reconciles on `pipeline.initialize()`.
   - *Trade-offs*: Best balance of Node-speed core testing, JS-level extensibility (auth callbacks, custom S3/tus transports), native crash durability, and low barrier for TS/RN open-source contributors. Trade-off is that starting the *next* queued job while JS is completely terminated requires waking JS or waiting for next app open (which is explicitly documented and handled by reconciliation).
2. **Approach 2 — Native-First Engine (Full State Machine + Queue + SQLite + Transfer in both Swift & Kotlin)**
   - *Trade-offs*: Can chain multi-file queues purely in native background without JS, but duplicates all orchestration logic and bugs across Swift and Kotlin, makes JS credential refresh callbacks and custom JS adapters very awkward, and raises contributor friction significantly.
3. **Approach 3 — Shared C++ Core (C++ TurboModule/JSI) + Swift/Kotlin Platform Shims**
   - *Trade-offs*: Single native implementation of state machine/SQLite, but CMake/NDK/C++ build complexity creates a steep barrier for external contributors and CI maintenance.

**Decision:** **Approach 1 (Hybrid)** was selected by the maintainer.

---

## 6. System Architecture & Package Layout

### High-Level Architecture

```text
React Native App (Bare RN >= 0.76 or Expo Dev Build)
        │
        ▼
react-native-media-pipeline  (Primary "batteries-included" npm package + Expo Config Plugin)
  ├── Public API: createMediaPipeline(), hooks/helpers, re-exported types & errors
  ├── @media-pipeline/core (Pure TS — bundled/re-exported & also publishable standalone)
  │     ├── Job State Machine (deterministic transition table)
  │     ├── Queue & Bounded Concurrency Scheduler
  │     ├── Retry Policy & Error Classifier
  │     ├── Startup Reconciler
  │     ├── Event Bus & Redacted Diagnostics
  │     └── Adapter Contracts (StorageAdapter, TransportAdapter, ProcessorAdapter)
  └── TurboModule Bridge (NativeMediaPipeline Spec via Codegen)
        ├── iOS (Swift):   OS sqlite3 Store + URLSession Transfer Engine
        └── Android (Kotlin): SQLiteOpenHelper Store + OkHttp/WorkManager Transfer Engine
```

### Monorepo Structure & npm Distribution (Incremental)

Created with `pnpm` workspaces + `Turborepo` (versions verified at bootstrap).

**Distribution model:** `@media-pipeline/core` is published to npm as a real runtime dependency of `react-native-media-pipeline` (and re-exported from `react-native-media-pipeline`). End users still install a single package (`npm i react-native-media-pipeline`), while future adapters (`@media-pipeline/processor-image`, `@media-pipeline/transport-s3`) share the exact same `@media-pipeline/core` package instance with zero dual-package `instanceof` mismatches. *(Requires reserving the `@media-pipeline` npm scope before first public alpha.)*

```text
react-native-media-pipeline/
├── packages/
│   ├── core/                    # @media-pipeline/core (pure TS, zero RN deps, real npm dep)
│   ├── react-native/            # react-native-media-pipeline (main package + Swift/Kotlin + Expo plugin)
│   └── testing/                 # @media-pipeline/testing (in-memory fakes, fault-injection transport, test clock)
├── apps/
│   ├── example-bare/            # Bare RN example & integration test harness
│   └── example-expo/            # Expo Dev Build example (verifies Config Plugin)
├── docs/
│   ├── superpowers/specs/       # Design specs
│   ├── architecture/decisions/  # ADRs
│   └── research/                # Dated competitive & platform constraint notes
└── .github/workflows/           # CI: lint, typecheck, core tests, Android & iOS builds
```

**Future packages (added only in their respective milestones, NOT in v0.1):**
- `packages/processor-image` (`@media-pipeline/processor-image` — v0.2)
- `packages/transport-s3` (`@media-pipeline/transport-s3` — v0.4)
- `packages/devtools` (`@media-pipeline/devtools` — v0.4)

### Dependency Direction Rules (Enforced in CI)
- `react-native-media-pipeline` → `@media-pipeline/core`
- `@media-pipeline/testing` → `@media-pipeline/core`
- Future adapters (`processor-image`, `transport-s3`) → `@media-pipeline/core`
- **Forbidden:** `@media-pipeline/core` importing `react-native` or any concrete adapter; circular dependencies.

---

## 7. Core Engine Design (`@media-pipeline/core`)

### 7.1 Job State Machine

**States:**
`queued` | `preparing` | `ready` | `uploading` | `retry_wait` | `verifying` | `completed` | `failed` | `cancelled` | `paused`

**Allowed Transitions:**

| From | Allowed To | Trigger / Notes |
|---|---|---|
| `queued` | `preparing`, `ready`, `cancelled` | `preparing` if processors configured; otherwise `ready` |
| `preparing` | `ready`, `retry_wait`, `failed`, `cancelled` | Processor completes, fails, or is cancelled |
| `ready` | `uploading`, `cancelled` | Scheduler acquires concurrency slot & dispatches transfer |
| `uploading` | `verifying`, `completed`, `retry_wait`, `failed`, `cancelled`, `paused` | `verifying` if `verifyResponse` callback provided; `paused` ONLY if transport capability `supportsPause === true` |
| `paused` | `uploading`, `cancelled` | Only when transport supports true resume |
| `retry_wait` | `preparing`, `ready`, `cancelled` | Backoff timer fires (re-prepares if temp file missing) |
| `verifying` | `completed`, `retry_wait`, `failed`, `cancelled` | App-level server verification succeeds or fails |
| `failed` | `queued` | Explicit user call `pipeline.retry(jobId)` |
| `cancelled` | `queued` | Explicit user call `pipeline.retry(jobId)` *(optional; resets attempt count)* |
| `completed` | *(terminal — none)* | Immutable once completed |

**Invariants:**
- Every invalid transition throws an internal `InvalidStateTransitionError` in tests and is logged/rejected safely in production.
- **Idempotency:** Duplicate or out-of-order native events (e.g., a late `progress` event after `completed` or duplicate `completed` events) are ignored without mutating terminal states.
- **Persistence Ordering:** Job intent and critical state transitions (`queued`, `ready`, `uploading`, `completed`, `failed`, `cancelled`) are persisted to storage *before* dispatching native work or emitting terminal events.

### 7.2 Queue, Concurrency & Scheduler
- **Ordering:** FIFO by `createdAt` (with optional numeric `priority`, default `0`, higher runs first).
- **Concurrency:** Configurable `concurrency` (default `3`, minimum `1`). Enforces active `preparing` + `uploading` slots independently or globally *(Assistant call: global active upload concurrency default `3`, with separate `prepareConcurrency` default `2` to avoid memory spikes when processing images in v0.2)*.
- **Cancellation:** Calling `pipeline.cancel(jobId)` transitions non-terminal jobs to `cancelled`, invokes active processor/transport abort hooks, cancels any active native task ID, and cleans up temporary working files (never deleting the caller's original `source.uri`).

### 7.3 Error Model & Retry Policy

All errors are normalized into `MediaPipelineError`:
```ts
export interface MediaPipelineError {
  code: MediaPipelineErrorCode;
  message: string;       // Safe, redacted message (never contains tokens/URLs with secrets)
  retryable: boolean;
  httpStatus?: number;
  retryAfterMs?: number; // Parsed from HTTP Retry-After header when present
  cause?: unknown;       // In-memory only; never persisted verbatim to SQLite
}
```

**Error Codes & Default Retry Classification:**
- **Retryable by default:** `NETWORK_UNAVAILABLE`, `NETWORK_TIMEOUT`, `RATE_LIMITED` (HTTP 429), `HTTP_ERROR` (5xx, 408).
- **Non-retryable by default:** `INVALID_SOURCE`, `FILE_NOT_FOUND`, `FILE_ACCESS_DENIED`, `UNSUPPORTED_MEDIA_TYPE`, `AUTHENTICATION_FAILED` (401/403 — unless `resolveRequest` succeeds on a single auth-refresh retry), `HTTP_ERROR` (other 4xx), `CANCELLED`.
- **Configurable / Context-dependent:** `PROCESSING_FAILED`, `STORAGE_ERROR`, `NATIVE_TASK_NOT_FOUND`, `NATIVE_EXECUTION_UNAVAILABLE`, `UNKNOWN`.

**Backoff Policy (Default):**
- `maxAttempts: 5`
- `initialDelayMs: 1_000`
- `maxDelayMs: 60_000`
- `backoff: 'exponential'` with full jitter (`random(0, min(maxDelayMs, initialDelayMs * 2^(attempt-1)))`), overridden by `retryAfterMs` when larger (capped at `maxDelayMs`).

---

## 8. Native SQLite Persistence & Startup Reconciliation

### 8.1 SQLite Schema (Version 1)

Managed natively inside Swift (`sqlite3` with `SQLITE_OPEN_FULLMUTEX` + `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`) and Kotlin (`SQLiteOpenHelper` with `enableWriteAheadLogging()`).

**Table: `schema_migrations`**
- `version INTEGER PRIMARY KEY`
- `applied_at INTEGER NOT NULL`

**Table: `media_jobs`**
- `id TEXT NOT NULL` (UUIDv4 or caller-supplied idempotency key)
- `pipeline_id TEXT NOT NULL DEFAULT 'default'`
- `PRIMARY KEY (pipeline_id, id)`
- `status TEXT NOT NULL`
- `priority INTEGER NOT NULL DEFAULT 0`
- `source_uri TEXT NOT NULL`
- `working_uri TEXT` (pipeline-owned staged/temp file path; cleaned up on completion/cancellation)
- `file_name TEXT NOT NULL`
- `mime_type TEXT NOT NULL`
- `source_size_bytes INTEGER`
- `prepared_size_bytes INTEGER`
- `destination_json TEXT NOT NULL` (**non-sensitive** destination descriptor: optional base URL, method, uploadType, fieldName; **never** auth headers or signed tokens)
- `metadata_json TEXT` (caller-provided non-sensitive metadata)
- `attempt_count INTEGER NOT NULL DEFAULT 0`
- `next_attempt_at INTEGER`
- `last_error_code TEXT`
- `last_error_message_safe TEXT`
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`

**Table: `media_transfers`**
- `id TEXT PRIMARY KEY`
- `pipeline_id TEXT NOT NULL DEFAULT 'default'`
- `job_id TEXT NOT NULL`
- `FOREIGN KEY (pipeline_id, job_id) REFERENCES media_jobs(pipeline_id, id) ON DELETE CASCADE`
- `platform TEXT NOT NULL` (`'ios' | 'android'`)
- `native_task_id TEXT NOT NULL`
- `native_status TEXT NOT NULL` (`'running' | 'completed' | 'failed' | 'cancelled'`)
- `bytes_sent INTEGER NOT NULL DEFAULT 0`
- `total_bytes INTEGER NOT NULL DEFAULT 0`
- `http_status INTEGER`
- `response_headers_safe TEXT` (JSON map of safe response headers such as `ETag`, `Content-Type`, `Location`; strips `Set-Cookie` and sensitive headers; persisted automatically when `verifyResponse` is configured)
- `response_body_safe TEXT` (bounded ≤ 16 KB response snippet; persisted automatically when `verifyResponse` is configured or opt-in enabled)
- `error_code TEXT`
- `error_message_safe TEXT`
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`

**Table: `media_attempts`**
- `id TEXT PRIMARY KEY`
- `pipeline_id TEXT NOT NULL DEFAULT 'default'`
- `job_id TEXT NOT NULL`
- `FOREIGN KEY (pipeline_id, job_id) REFERENCES media_jobs(pipeline_id, id) ON DELETE CASCADE`
- `attempt_number INTEGER NOT NULL`
- `started_at INTEGER NOT NULL`
- `finished_at INTEGER`
- `outcome TEXT` (`'completed' | 'failed' | 'cancelled'`)
- `error_code TEXT`
- `http_status INTEGER`

**Write & Retention Policies:**
- **Progress throttling**: Native layer emits progress events to JS at most every `200ms`, and persists `bytes_sent` to SQLite at most every `1000ms` or `≥ 5%` change (plus always on terminal state) to minimize flash wear.
- **Retention**: Configurable `retention.completedTtlMs` (default 7 days) and `retention.maxCompletedJobs` (default 500), pruned lazily during `initialize()`.
- **Corruption recovery**: If `PRAGMA quick_check` fails on open, rename corrupt DB file to `.corrupt.<timestamp>`, create a fresh DB, and emit a `storage_recovered` diagnostic event so the app never crash-loops.

### 8.2 Startup Reconciliation Algorithm (`pipeline.initialize()`)

Because native transfers can finish or fail while the JS runtime is suspended or terminated, `initialize()` runs a deterministic reconciliation pass before scheduling new work:

1. Load all non-terminal jobs from SQLite (`queued`, `preparing`, `ready`, `uploading`, `retry_wait`, `verifying`, `paused`).
2. Query `NativeMediaPipeline.getActiveTransfers()` for all live OS transfer tasks (`URLSession` tasks on iOS; `WorkManager` / active worker IDs on Android) and read latest `media_transfers` rows written natively while JS was dead.
3. Reconcile each job:
   - **Case A — Job is `uploading`, native transfer already wrote `native_status = 'completed'`**: transition job to `verifying` (if `verifyResponse` configured) or `completed`; clean up `working_uri`; emit `completed`.
   - **Case B — Job is `uploading`, native transfer wrote `native_status = 'failed'`**: classify error; transition to `retry_wait` (if retryable & attempts remain) or `failed`; emit `failed`/`retry_scheduled`.
   - **Case C — Job is `uploading`, native task is still actively running in OS**: re-attach JS event listeners to `native_task_id` and resume progress observation without duplicating the upload.
   - **Case D — Job is `uploading` or `preparing`, but NO live native task exists and no terminal transfer row was recorded** (e.g., OS killed process mid-flight or user force-quit): mark stale transfer as `failed (NATIVE_TASK_NOT_FOUND)`, apply retry policy (move to `retry_wait` or `failed` if max attempts exceeded).
   - **Case E — Live OS native task exists with NO matching local job in SQLite** (orphaned task): cancel the orphaned native task to prevent wasted bandwidth.
4. Schedule all `queued`, `ready`, and due `retry_wait` jobs up to `concurrency`.

---

## 9. Native Platform Strategy (iOS & Android)

### 9.1 Shared TurboModule Spec (`NativeMediaPipeline`)

Defined via React Native Codegen (`NativeMediaPipeline.ts`). All store, transfer, and event operations are scoped by `pipelineId` (default `'default'`) so multiple named pipelines are strictly isolated during storage queries and startup reconciliation:
- **Capabilities**: `getCapabilities(): Promise<PlatformCapabilities>` (reports OS version, background transfer support, pause/resume support, max recommended concurrency).
- **File staging & cleanup**: `stageSourceFile(pipelineId, jobId, sourceUri): Promise<{ workingUri: string; sizeBytes: number }>`, `deleteWorkingFile(workingUri): Promise<void>`.
  - Default `stagingMode: 'auto'` stages non-durable URIs (Android `content://` and OS temp/cache picker paths) into app-private pipeline storage (`working_uri`) during `enqueue()`, guaranteeing crash/restart recovery without Android `SecurityException`. Callers may opt into `'always'` or `'never'`.
  - iOS `ph://` PhotoKit URIs are explicitly **out of scope for v0.1** (callers pass `file://` exported by their picker) to avoid forcing Photo Library permission declarations into the core library.
- **Store operations**: `storeInitialize(pipelineId, config)`, `storeInsertJobIfAbsent(pipelineId, job): Promise<{ inserted: boolean; job: MediaJob }>`, `storeUpdateJobStatus(pipelineId, update)`, `storeGetJob(pipelineId, id)`, `storeListJobs(pipelineId, filter)`, `storeDeleteJobs(pipelineId, ids)`, `storeRecordAttempt(pipelineId, attempt)`, `storePrune(pipelineId, retention)`.
- **Transfer operations**: `startTransfer(pipelineId, request: NativeTransferRequest): Promise<{ nativeTaskId: string }>`, `cancelTransfer(pipelineId, nativeTaskId: string): Promise<void>`, `getActiveTransfers(pipelineId): Promise<NativeTransferSnapshot[]>`.
  - `NativeTransferRequest` supports `url`, `method`, `headers`, `uploadType` (`'binary' | 'multipart'`), `fieldName`, optional multipart `fields?: Record<string, string>` (for S3 POST policies), and `captureResponse: boolean` (automatically `true` when `verifyResponse` is configured).
- **Events** (New Architecture TurboModule EventEmitter):
  - `onTransferProgress`: `{ pipelineId, jobId, nativeTaskId, bytesSent, totalBytes }`
  - `onTransferStateChange`: `{ pipelineId, jobId, nativeTaskId, status, httpStatus?, responseHeaders?, responseBody?, errorCode?, errorMessage? }`

### 9.2 iOS Strategy (Swift)
- **v0.1 (Alpha)**: `URLSession` default ephemeral/standard configuration using file-based streaming (`uploadTask(with:fromFile:)`) for binary (`PUT`/`POST`) and streamed multipart body written to a temp file (avoids loading large media into RAM).
- **v0.3 (Beta — Background Execution)**: `URLSessionConfiguration.background(withIdentifier: "<bundleId>.media-pipeline.bg.<pipelineId>")` with `isDiscretionary = false` (configurable) and `sessionSendsLaunchEvents = true`.
  - Native `URLSessionTaskDelegate` updates SQLite directly on `didCompleteWithError` even when JS is not running.
  - Exposes `MediaPipelineBackgroundHandler.handleEventsForBackgroundURLSession(...)` for `AppDelegate`, wired automatically by the **Expo Config Plugin** (via `withAppDelegate`) and documented for Bare RN.
  - **Honest iOS limitation**: Transfers do NOT continue if the user manually force-quits the app from the App Switcher; `resolveRequest` cannot run while JS is dead, so background transfers rely on valid credentials/presigned URLs issued at dispatch time.

### 9.3 Android Strategy (Kotlin)
- **v0.1 (Alpha)**: Coroutine-backed streaming upload via `HttpURLConnection` (zero extra third-party native HTTP dependency in v0.1, or `OkHttp` if already present via RN's bundled OkHttp — *builder to verify RN 0.76+ bundled OkHttp compatibility to keep APK size minimal*). Streams directly from the staged `working_uri` (or `file://` when `stagingMode: 'never'`) without loading the full file into memory.
- **v0.3 (Beta — Background Execution)**: `WorkManager` (`OneTimeWorkRequest` tagged `media-pipeline:<pipelineId>` with `NetworkType.CONNECTED`) for persistent deferrable uploads, paired with Foreground Service notification (`ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC`) and Android 14+ User-Initiated Data Transfer API evaluation for user-started large uploads.
  - Worker updates native SQLite directly on completion/failure.
  - **Expo Config Plugin** (`withAndroidManifest`) configures required foreground service permissions/declarations cleanly.
  - **Honest Android limitation**: Transfers do NOT survive user **Force Stop**; aggressive OEM battery managers (Xiaomi, Samsung, Huawei) may defer background work unless foreground service / battery exemption is used.

---

## 10. Public TypeScript API Specification

### 10.1 Batteries-Included Usage (Default)

```ts
import { createMediaPipeline } from 'react-native-media-pipeline';

const pipeline = createMediaPipeline({
  concurrency: 3,
  retry: {
    maxAttempts: 5,
    initialDelayMs: 1_000,
    maxDelayMs: 60_000,
    backoff: 'exponential',
  },
  // Called fresh right before each upload attempt — secrets are NEVER persisted to SQLite
  resolveRequest: async (job) => {
    const token = await authStore.getFreshAccessToken();
    return {
      url: job.destination.url,
      method: job.destination.method ?? 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    };
  },
});

await pipeline.initialize();

const job = await pipeline.enqueue({
  source: {
    uri: photo.uri, // file:// or Android content://
    fileName: 'inspection-photo.jpg',
    mimeType: 'image/jpeg',
  },
  destination: {
    url: 'https://api.example.com/uploads',
    method: 'POST',
    uploadType: 'multipart', // 'binary' | 'multipart'
    fieldName: 'file',
  },
  metadata: {
    claimId: 'CLM-1024', // Non-sensitive app metadata only
  },
});

const unsubscribe = pipeline.on('progress', (event) => {
  console.log(event.jobId, event.bytesSent, event.totalBytes);
});

// Cleanup on app/screen teardown
unsubscribe();
await pipeline.dispose();
```

### 10.2 Core Methods
- `createMediaPipeline(options?: MediaPipelineOptions): MediaPipeline` (no hidden global singleton; apps may instantiate one or multiple named pipelines via `pipelineId`, default `'default'`).
  - `resolveRequest?: (job: MediaJob) => Promise<ResolvedUploadRequest>` returns `{ url, method?, headers?, fields? }`. When `resolveRequest` is provided, `destination.url` is optional at `enqueue()` time (ideal for short-lived S3 presigned URLs).
  - `verifyResponse?: (ctx: { job: MediaJob; httpStatus: number; headers: Record<string, string>; body?: string }) => Promise<void>` runs during `verifying` (including post-restart Case A reconciliation); configuring it automatically enables safe response header/body capture in `media_transfers`.
- `initialize(): Promise<ReconciliationReport>` — opens SQLite, runs migrations, reconciles active/completed native tasks for this `pipelineId`, starts scheduler.
- `dispose(): Promise<void>` — detaches JS listeners and stops JS scheduling timers (does *not* cancel active OS background transfers unless `cancelActive: true` is passed).
- `enqueue(input: EnqueueJobInput): Promise<MediaJob>` — validates input, stages non-durable URIs if `stagingMode` requires it, persists `queued` job idempotently via `storeInsertJobIfAbsent` (if a caller-supplied `id` already exists in this pipeline, returns the existing `MediaJob` as a no-op without overwriting it), and triggers scheduler.
- `getJob(jobId: string): Promise<MediaJob | null>`
- `listJobs(filter?: ListJobsFilter): Promise<MediaJob[]>`
- `cancel(jobId: string): Promise<void>`
- `retry(jobId: string): Promise<MediaJob>` — explicitly re-queues a `failed` or `cancelled` job (resets `attemptCount`).
- `reconcile(): Promise<ReconciliationReport>`
- `getCapabilities(): Promise<PlatformCapabilities>`
- `on<K extends PipelineEventName>(event: K, listener: (payload: PipelineEvents[K]) => void): () => void`

### 10.3 Adapter Contracts (Pluggable)
- **`StorageAdapter`**: defaults to Native SQLite (`createNativeSQLiteStorage()`). Can be swapped for custom or in-memory (`createMemoryStorage()` in `@media-pipeline/testing`).
- **`TransportAdapter`**: defaults to Native HTTP (`createNativeHttpTransport()`). Exposes `capabilities: { supportsBackground, supportsPause, supportsMultipart }`, `upload(context)`, `cancel(nativeTaskId)`, `getActiveTransfers()`.
- **`ProcessorAdapter`**: optional ordered array of processors (`processors?: ProcessorAdapter[]`) executed during `preparing` stage; returns a new `workingUri` without mutating `source.uri`.

---

## 11. Security & Privacy Invariants

1. **Zero Secret Persistence**: `MediaJob.destination` persisted in SQLite contains only non-sensitive routing config. Headers/tokens and short-lived presigned URLs are resolved at execution time via `resolveRequest(job)` and passed directly to the native transfer request in memory.
2. **Redacted Logs & Diagnostics**: Built-in logger/diagnostic exporter strips `Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, and URL query parameters (`?X-Amz-Signature=...`, `?token=...`) by default.
3. **URI Validation**: Native layer validates URI schemes (`file://`, Android `content://`) and rejects path traversal (`..`) when creating temporary working files. (`ph://` is intentionally excluded in v0.1 to avoid requiring Photo Library permissions.)
4. **TLS Enforcement**: Uses OS default ATS (iOS) and Network Security Config (Android); never ships insecure TLS bypass flags.
5. **No Default Telemetry**: Zero outbound network calls except to caller-configured upload destinations.

---

## 12. Phased Release Scope & Verification Strategy

| Release | Scope | Exit Criteria |
|---|---|---|
| **v0.1 Alpha** | Monorepo (`core`, `react-native`, `testing`), deterministic state machine, queue/concurrency, retry policy, Native SQLite (Swift/Kotlin) + migrations, Native HTTP transfer (binary + multipart), `resolveRequest` auth hook, Expo Config Plugin, `example-bare` + `example-expo`, CI (lint, typecheck, unit tests, Android/iOS build). | End-to-end multi-file upload, progress, cancel, retry, and app-restart recovery working on iOS Simulator & Android Emulator; core unit tests & local HTTP integration tests green. |
| **v0.2 Alpha** | Hardened startup reconciliation, network-loss/timeout fault testing, `@media-pipeline/processor-image` (metadata validation, resize, compress, EXIF policy, temp file cleanup). | Verified crash/restart & fault-injection suites; image processing memory & cleanup benchmarks documented. |
| **v0.3 Beta** | True OS background transfers (iOS background `URLSession` + `AppDelegate` handler; Android `WorkManager` + Foreground Service notification), physical device compatibility matrix. | Verified on physical iOS & Android devices across backgrounding, screen lock, network drop, and process death; limitations honestly documented. |
| **v0.4 Beta** | `@media-pipeline/transport-s3` (presigned & multipart adapter), opt-in redacted diagnostics (`@media-pipeline/devtools`), documentation site. | Adapter contract frozen for community feedback; external beta testers onboarded. |
| **v1.0** | API stabilization, security audit, reproducible benchmarks, migration guides, Changesets automated npm release (with maintainer approval). | Zero release-blocking defects; full compatibility matrix verified. |

---

## 13. Decisions Made by Assistant (for Maintainer Review)

These calls were made to keep the spec concrete and unblocked; override any of them before we move to planning:
1. **Minimum versions**: RN ≥ 0.76, Expo SDK ≥ 52, iOS ≥ 15.1, Android `minSdk` ≥ 24 / `targetSdk` ≥ 35.
2. **URI staging (Builder Check #1 → 1A)**: Default `stagingMode: 'auto'` stages non-durable URIs (Android `content://` and OS temp picker files) into pipeline-managed internal storage (`working_uri`) during `enqueue()` so crash/restart recovery never fails with `SecurityException`; iOS `ph://` excluded in v0.1 to avoid forcing Photo Library permissions.
3. **npm distribution (Builder Check #4 → 2A)**: Publish `@media-pipeline/core` as a real npm dependency of `react-native-media-pipeline` from v0.1 (single install `npm i react-native-media-pipeline` for users, zero dual-package `instanceof` conflicts for v0.2/v0.4 adapters).
4. **Multi-pipeline isolation (Builder Check #2)**: Partition single SQLite DB by `pipeline_id`, scope all TurboModule methods/events by `pipelineId`, and namespace iOS `URLSession` identifier (`<bundleId>.media-pipeline.bg.<pipelineId>`) and Android `WorkManager` tags (`media-pipeline:<pipelineId>`).
5. **`resolveRequest` & `verifyResponse` contract (Builder Check #3)**: `destination.url` is optional when `resolveRequest` is supplied; `resolveRequest` may return multipart `fields`; configuring `verifyResponse` automatically persists bounded safe response headers (e.g., `ETag`, stripping `Set-Cookie`) and body snippet (≤ 16 KB) in `media_transfers` for post-restart Case A reconciliation.
6. **Idempotent `enqueue()` (Builder Check #5)**: Duplicate caller-supplied `id` returns the existing `MediaJob` as an idempotent no-op via `storeInsertJobIfAbsent` (`INSERT OR IGNORE`); callers use `pipeline.retry(jobId)` to explicitly re-run `failed`/`cancelled` jobs.
7. **Concurrency, throttling & retention defaults**: Default upload `concurrency = 3` (`prepareConcurrency = 2` in v0.2); JS progress throttled to `200ms`, SQLite progress writes throttled to `1000ms` or `≥ 5%` delta; prune `completed` jobs older than 7 days or beyond 500 records on `initialize()`.
8. **v0.1 scope**: Start directly with v0.1 Alpha implementation after this spec + plan are approved, keeping lightweight dated research notes in `docs/research/` rather than blocking for weeks on standalone research docs.

## 14. Left to the Builder (Implementation Details)

- Exact `pnpm`, `turbo`, TypeScript, ESLint/Biome, and Jest/Vitest tool versions (to be verified against current stable releases at repo bootstrap).
- Whether Android v0.1 HTTP streaming uses `HttpURLConnection` directly or React Native's bundled `OkHttp` (choose whichever avoids version conflicts and keeps APK footprint minimal).
- Exact SQLite C-API wrapper structure in Swift (lightweight internal wrapper vs. thin helper) — must avoid heavy external CocoaPods dependencies.
- Exact UI layout of `apps/example-bare` and `apps/example-expo` test harness screens.
