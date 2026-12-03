# react-native-media-pipeline

[![CI](https://github.com/haevynx/react-native-media-pipeline/actions/workflows/ci.yml/badge.svg)](https://github.com/haevynx/react-native-media-pipeline/actions/workflows/ci.yml)
[![npm beta](https://img.shields.io/npm/v/react-native-media-pipeline/beta)](https://www.npmjs.com/package/react-native-media-pipeline)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Status:** Public Beta (`v0.4.0-beta.0`) published on npm with provenance.

```bash
npm install react-native-media-pipeline@beta
```

One pipeline. Any media. Any backend. Reliable execution.

`react-native-media-pipeline` is a TypeScript-first, New Architecture React Native toolkit for preparing, queueing, persisting, uploading, and recovering media jobs.

## Architecture & Packages

- **`@rn-media-pipeline/core`** _(pure TypeScript, zero React Native dependencies)_ — Deterministic job state machine, bounded upload & preparation concurrency (`concurrency`, `prepareConcurrency`), retry policy with jitter and `Retry-After` support, redacted diagnostics, and startup reconciler.
- **`react-native-media-pipeline`** _(React Native New Architecture TurboModule + Expo Config Plugin)_ — Batteries-included runtime bridging `@rn-media-pipeline/core` to OS-native SQLite persistence (`sqlite3` on iOS, `SQLiteOpenHelper` on Android), foreground & OS background transfers (`URLSessionConfiguration.background` on iOS, `WorkManager` + Foreground Service on Android).
- **`@rn-media-pipeline/processor-image`** _(optional OS-native image processor)_ — Magic-byte validation, memory-efficient downsampling & compression, and privacy-first EXIF stripping (`strip` / `keep_orientation` / `keep_all`) using iOS `ImageIO` and Android `BitmapFactory` + `ExifInterface`.
- **`@rn-media-pipeline/transport-s3`** _(optional S3-compatible adapter)_ — Presigned PUT/POST request resolver, `ETag` response verification, and S3 multipart upload coordinator without embedding cloud secrets on mobile devices.
- **`@rn-media-pipeline/devtools`** _(optional local diagnostics)_ — Opt-in bounded event collector and redacted JSON snapshot exporter.
- **`@rn-media-pipeline/testing`** — In-memory storage fakes, deterministic clock, local HTTP test server, and fault-injection transport for unit and integration testing.

## Design Goals & Constraints

- **React Native New Architecture only:** Targets React Native `>= 0.76` (TurboModules + Codegen) and Expo SDK `>= 52`.
- **Zero extra SQLite peer dependencies:** Uses OS-bundled SQLite directly inside the native module.
- **Zero secret persistence:** Dynamic request signing / auth refresh via `resolveRequest` without storing tokens or presigned query strings in SQLite.
- **Honest OS guarantees:** Does not claim upload continuation after user force-quit (iOS) or force-stop (Android).

## Workspace Commands

```bash
pnpm install
pnpm check:boundaries
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Documentation

- [Getting Started & Recipes](docs/guides/getting-started.md)
- [Architecture & Startup Reconciliation](docs/guides/architecture-and-reconciliation.md)
- [Background Upload Behavior & Platform Constraints](docs/platform/background-behavior.md)
- [Maintainer Release Checklist](docs/guides/release-checklist.md)
- [Roadmap](ROADMAP.md)
- [Good First Issues](docs/community/good-first-issues.md)
- [Design Specification](docs/superpowers/specs/2026-12-03-react-native-media-pipeline-design.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)

## License

[MIT](LICENSE)
