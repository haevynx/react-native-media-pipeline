# react-native-media-pipeline

[![CI](https://github.com/haevynx/react-native-media-pipeline/actions/workflows/ci.yml/badge.svg)](https://github.com/haevynx/react-native-media-pipeline/actions/workflows/ci.yml)
[![npm beta](https://img.shields.io/npm/v/react-native-media-pipeline)](https://www.npmjs.com/package/react-native-media-pipeline)
[![Docs](https://img.shields.io/badge/Docs-Live%20Site-3B82F6)](https://haevynx.github.io/react-native-media-pipeline/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/haevynx/react-native-media-pipeline/blob/main/LICENSE)

**One pipeline. Any media. Any backend. Reliable execution.**

> **Interactive Docs & Architecture Explorer:** [haevynx.github.io/react-native-media-pipeline](https://haevynx.github.io/react-native-media-pipeline/)

A TypeScript-first, New Architecture (TurboModule) React Native toolkit for preparing, queueing, persisting, uploading, and recovering media jobs across unstable mobile networks, background execution, and app restarts.

---

## Why `react-native-media-pipeline`?

| Feature                                          | `react-native-media-pipeline`                             | DIY (`fetch` + `AsyncStorage` + forks)            |
| ------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------- |
| **React Native New Architecture (TurboModules)** | Native Swift & Kotlin                                     | Inconsistent / unmaintained forks                 |
| **Expo Dev Builds (CNG)**                        | First-class Expo Config Plugin                            | Manual native patching                            |
| **Durable Persistence**                          | Built-in OS SQLite (0 extra peer deps)                    | Peer-dep conflicts (`expo-sqlite` vs `op-sqlite`) |
| **Crash & Restart Reconciliation**               | Deterministic Cases A–E reconciler                        | Manual glue code                                  |
| **OS Background Transfers**                      | iOS `URLSession` background + Android `WorkManager` / FGS | Stops when JS suspends                            |
| **Secret Safety**                                | Dynamic `resolveRequest()` — zero secrets in SQLite       | Tokens often leaked in persisted queues           |

---

## Requirements

- **React Native** `>= 0.76` (New Architecture enabled)
- **Expo SDK** `>= 52` (Development Builds / CNG) or Bare React Native
- **iOS** `>= 15.1` · **Android** `minSdk >= 24`, `targetSdk >= 35`

---

## Installation

```bash
npm install react-native-media-pipeline
# or
pnpm add react-native-media-pipeline
```

**Optional zero-bloat adapters:**

```bash
# OS-native image resize, compression & EXIF GPS stripping (ImageIO / BitmapFactory)
npm install @rn-media-pipeline/processor-image

# S3-compatible presigned PUT/POST & multipart coordinator
npm install @rn-media-pipeline/transport-s3

# tus.io 1.0.0 resumable chunked uploads (Supabase Storage, Cloudflare Stream, Mux)
npm install @rn-media-pipeline/transport-tus

# Opt-in local redacted diagnostics snapshot exporter
npm install @rn-media-pipeline/devtools
```

### Expo Config Plugin (`app.json`)

```json
{
  "expo": {
    "plugins": [
      [
        "react-native-media-pipeline",
        {
          "enableBackgroundModes": true
        }
      ]
    ]
  }
}
```

---

## Quick Start

```ts
import { createMediaPipeline } from 'react-native-media-pipeline';

const pipeline = createMediaPipeline({
  pipelineId: 'uploads',
  concurrency: 3,
  prepareConcurrency: 2,
  background: {
    enabled: true,
    androidNotification: {
      channelId: 'media_uploads',
      title: 'Uploading media',
      text: 'Your upload continues in the background',
    },
  },
  // Resolved fresh right before each attempt — secrets are NEVER persisted to SQLite
  resolveRequest: async (job) => {
    const token = await authStore.getFreshAccessToken();
    return {
      url: job.destination.url ?? 'https://api.example.com/uploads',
      method: 'POST',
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
    uploadType: 'multipart',
    fieldName: 'file',
  },
});

const unsubscribe = pipeline.on('progress', (event) => {
  console.log(event.jobId, Math.round(event.fraction * 100) + '%');
});
```

---

## Combining Image Processing + S3 Presigned Uploads

```ts
import { createMediaPipeline } from 'react-native-media-pipeline';
import { createImageProcessor } from '@rn-media-pipeline/processor-image';
import { createS3PresignedResolver, verifyS3Response } from '@rn-media-pipeline/transport-s3';

const pipeline = createMediaPipeline({
  processors: [
    createImageProcessor({
      maxWidth: 1920,
      maxHeight: 1920,
      quality: 0.82,
      format: 'jpeg',
      exifPolicy: 'strip', // Applies orientation upright, then strips GPS/EXIF
    }),
  ],
  resolveRequest: createS3PresignedResolver({
    getPresignedUpload: async (job) => {
      const res = await fetch('https://api.example.com/uploads/presign', {
        method: 'POST',
        body: JSON.stringify({ jobId: job.id, mimeType: job.source.mimeType }),
      });
      return res.json();
    },
  }),
  verifyResponse: verifyS3Response,
});
```

---

## Honest OS Background Guarantees

- **App backgrounded / screen locked:** Uploads continue natively via iOS `URLSessionConfiguration.background` and Android `WorkManager` / Foreground Service, writing terminal outcomes directly to native SQLite even when JS suspends.
- **App restarted after OS kill:** Calling `await pipeline.initialize()` reconciles completed, failed, still-running, stale, and orphaned OS tasks deterministically.
- **User force-quit (iOS) / Force Stop (Android):** Neither OS guarantees continued transfers after manual user termination; next launch automatically recovers stale jobs via the retry policy.

---

## Ecosystem Packages

- [`react-native-media-pipeline`](https://www.npmjs.com/package/react-native-media-pipeline) — Main batteries-included React Native package + Expo Config Plugin
- [`@rn-media-pipeline/core`](https://www.npmjs.com/package/@rn-media-pipeline/core) — Platform-independent TypeScript orchestrator & state machine
- [`@rn-media-pipeline/processor-image`](https://www.npmjs.com/package/@rn-media-pipeline/processor-image) — OS-native image validation, downsampling, compression & EXIF stripping
- [`@rn-media-pipeline/transport-s3`](https://www.npmjs.com/package/@rn-media-pipeline/transport-s3) — S3-compatible presigned PUT/POST & multipart coordinator
- [`@rn-media-pipeline/devtools`](https://www.npmjs.com/package/@rn-media-pipeline/devtools) — Local redacted diagnostics collector

---

## Documentation & Links

- [Getting Started Guide](https://github.com/haevynx/react-native-media-pipeline/blob/main/docs/guides/getting-started.md)
- [Architecture & Startup Reconciliation](https://github.com/haevynx/react-native-media-pipeline/blob/main/docs/guides/architecture-and-reconciliation.md)
- [Background Upload Behavior & OS Constraints](https://github.com/haevynx/react-native-media-pipeline/blob/main/docs/platform/background-behavior.md)
- [GitHub Repository & Issues](https://github.com/haevynx/react-native-media-pipeline)

## License

[MIT](https://github.com/haevynx/react-native-media-pipeline/blob/main/LICENSE)
