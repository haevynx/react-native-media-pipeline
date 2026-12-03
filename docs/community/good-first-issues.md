# Scoped `good first issue` Ideas for Contributors

Copy these directly into GitHub Issues (label: `good first issue`, `help wanted`) to make onboarding effortless for external contributors:

1. **Add React hooks (`useMediaJob`, `useMediaPipelineJobs`) to `react-native-media-pipeline`** (`feature`, `good first issue`)
   - Subscribe to `status_changed` and `progress` events for a single `jobId` or filtered job list with automatic cleanup on unmount.
2. **Add `workspace-escape` relative path unit test in `scripts/__tests__/check-boundaries.test.mjs`** (`test`, `good first issue`)
   - Cover the existing relative path escape guard in `scripts/check-boundaries.mjs` and harden regex/string literal comment stripping.
3. **Add `tus` resumable upload protocol adapter (`@rn-media-pipeline/transport-tus`)** (`feature`, `help wanted`)
   - Implement `TransportAdapter` with `supportsPause: true` for tus.io resumable endpoints (enabling real `paused` ↔ `uploading` transitions).
4. **Add iOS background `URLSession` task restoration integration test** (`native-ios`, `test`)
   - Verify `HttpTransferEngine.getActiveTransfers(pipelineId)` reconciles restored background tasks by `taskDescription`.
5. **Add Android 14+ User-Initiated Data Transfer API evaluation & prototype** (`native-android`, `help wanted`)
   - Prototype `JobInfo.Builder.setUserInitiated(true)` alongside `WorkManager` for large user-triggered uploads on Android 14+.
6. **Add reproducible image-processing memory & latency benchmark harness in `benchmarks/`** (`performance`, `good first issue`)
   - Benchmark 1×2 MB JPEG, 10×5 MB JPEGs, and 50 small images with published device/OS methodology.
