# Background Upload Behavior & Platform Constraints

`react-native-media-pipeline` provides **platform-aware background transfers** behind a single TypeScript API, while remaining transparent about real iOS and Android OS constraints.

## Enabling Background Transfers

```ts
import { createMediaPipeline } from 'react-native-media-pipeline';

const pipeline = createMediaPipeline({
  pipelineId: 'uploads',
  background: {
    enabled: true,
    iosDiscretionary: false,
    androidNotification: {
      channelId: 'media_uploads',
      title: 'Uploading media',
      text: 'Your files are uploading in the background',
    },
  },
  resolveRequest: async (job) => ({
    url: await fetchShortLivedPresignedUrl(job.id),
    method: 'PUT',
  }),
});
```

## Platform Comparison

| Capability / Constraint              | iOS (`URLSessionConfiguration.background`)                                                                                                | Android (`WorkManager` + Foreground Service)                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS mechanism**                     | File-based `URLSession.uploadTask(with:fromFile:)` in a background session (`<bundleId>.media-pipeline.bg.<pipelineId>`)                  | `OneTimeWorkRequest` tagged `media-pipeline:<pipelineId>` with `NetworkType.CONNECTED` + optional `FOREGROUND_SERVICE_TYPE_DATA_SYNC` notification    |
| **App backgrounded / screen locked** | Continues via OS `nsurlsessiond` daemon even if JS runtime suspends                                                                       | Continues via WorkManager / Foreground Service                                                                                                        |
| **JS runtime terminated by OS**      | In-flight transfer continues; native delegate writes terminal state directly to SQLite; `pipeline.initialize()` reconciles on next launch | In-flight worker writes terminal state directly to SQLite; `pipeline.initialize()` reconciles on next launch                                          |
| **User force-quit / Force Stop**     | **NOT guaranteed.** iOS cancels background sessions on user swipe-kill; next launch reconciles stale jobs via Case D retry                | **NOT guaranteed.** Android stops all WorkManager jobs on user Force Stop until user reopens the app                                                  |
| **Auth / Presigned URL expiry**      | `resolveRequest` cannot run while JS is dead; use short-lived presigned URLs issued at dispatch time                                      | Secrets are NEVER persisted in WorkManager `Data`; passed via an ephemeral `0600` app-private handoff file deleted immediately on worker start/cancel |
| **Queue chaining while JS dead**     | Next queued job starts when app relaunches or JS wakes and calls `initialize()`                                                           | Next queued job starts when app relaunches or JS wakes and calls `initialize()`                                                                       |

## Setup

### Expo Dev Builds (CNG)

Add the plugin to `app.json` with `enableBackgroundModes: true`:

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

The Config Plugin automatically:

- Wires `MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession` into iOS `AppDelegate` (idempotently, skipping if a handler already exists).
- Adds `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_DATA_SYNC` permissions to `AndroidManifest.xml`.

### Bare React Native

- **iOS:** Forward `application(_:handleEventsForBackgroundURLSession:completionHandler:)` in `AppDelegate.swift` to `MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession(identifier:completionHandler:)`.
- **Android:** Declare `android.permission.FOREGROUND_SERVICE` and `android.permission.FOREGROUND_SERVICE_DATA_SYNC` in `AndroidManifest.xml` when using foreground service notifications.
