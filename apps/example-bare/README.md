# Example Bare App (`react-native` >= 0.76 New Architecture)

Minimal React Native New Architecture harness for `react-native-media-pipeline`.

## Features Demonstrated

- `createMediaPipeline` with ephemeral `resolveRequest` auth headers and `verifyResponse` ETag check
- Enqueue 1 or N files with per-job progress tracking
- Cancel, retry, and manual `reconcile()` (restart recovery simulation)
- Redacted diagnostics (`redactUrl`, `redactHeaders`, `redactErrorMessage`)

## Running Locally

1. Initialize a React Native >= 0.76 New Architecture host project (with `newArchEnabled=true` on Android and `RCT_NEW_ARCH_ENABLED=1` on iOS).
2. Install `react-native-media-pipeline` from this workspace (`packages/react-native`).
3. Render `src/App.tsx` as your root component and run `npx react-native run-ios` or `npx react-native run-android`.
