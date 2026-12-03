# Getting Started

## Requirements

- **React Native** `>= 0.76` with **New Architecture** enabled (TurboModules + Codegen)
- **Expo SDK** `>= 52` (Development Builds / CNG) or Bare React Native
- **iOS** `>= 15.1` · **Android** `minSdk >= 24` (`targetSdk >= 35`)

## 1. Install

```bash
pnpm add react-native-media-pipeline
# Optional adapters:
pnpm add @rn-media-pipeline/processor-image @rn-media-pipeline/transport-s3 @rn-media-pipeline/devtools
```

No external SQLite package is required — `react-native-media-pipeline` uses OS-bundled SQLite (`sqlite3` on iOS, `SQLiteOpenHelper` on Android) directly inside its native TurboModule.

## 2. Configure Expo (or Bare RN)

### Expo Dev Build (`app.json`)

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

Then rebuild your native dev client (`npx expo prebuild --clean`).

### Bare React Native

- **iOS:** `cd ios && pod install`. If using background transfers, forward `application(_:handleEventsForBackgroundURLSession:completionHandler:)` in `AppDelegate.swift` to `MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession(identifier:completionHandler:)`.
- **Android:** Autolinking registers `MediaPipelinePackage` automatically. Add `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_DATA_SYNC` permissions when using background notifications.

## 3. Create a Pipeline & Enqueue Uploads

```ts
import { createMediaPipeline } from 'react-native-media-pipeline';
import { createImageProcessor } from '@rn-media-pipeline/processor-image';
import { createS3PresignedResolver, verifyS3Response } from '@rn-media-pipeline/transport-s3';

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

await pipeline.initialize();

const job = await pipeline.enqueue({
  source: {
    uri: photo.uri,
    fileName: 'inspection.jpg',
    mimeType: 'image/jpeg',
  },
  destination: {
    uploadType: 'binary',
  },
});

const unsubscribe = pipeline.on('progress', (ev) => {
  console.log(ev.jobId, Math.round(ev.fraction * 100) + '%');
});
```

## 4. Local Redacted Diagnostics (Optional)

```ts
import { createDiagnosticsCollector } from '@rn-media-pipeline/devtools';

const diagnostics = createDiagnosticsCollector(pipeline, { maxEvents: 200 });
// Later, when a user taps "Export Diagnostics":
const snapshot = await diagnostics.exportSnapshot(); // Tokens, cookies & signed URLs stripped
```
