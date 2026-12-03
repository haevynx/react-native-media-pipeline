# Contributing to react-native-media-pipeline

Thank you for your interest in contributing! This repository is a `pnpm` + Turborepo monorepo for a TypeScript-first, React Native New Architecture media upload pipeline.

## Prerequisites

- **Node.js** `>= 20`
- **pnpm** `11.x` (managed via `corepack enable` or standalone `pnpm`)

## Getting Started

```bash
pnpm install
pnpm check:boundaries
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
```

## Architecture & Module Boundaries

- `@rn-media-pipeline/core` (`packages/core`) is pure TypeScript and **must never** import `react-native`, `react`, `expo`, SQLite drivers, AWS/S3 SDKs, or concrete adapter packages.
- Boundary rules are enforced automatically by `pnpm check:boundaries` (`scripts/check-boundaries.mjs`) and run in CI.
- All code is licensed under the MIT License. Only submit original work you have the right to contribute under MIT.

## Pull Request Checklist

1. Keep changes focused and well-tested (add unit tests for core/adapter logic).
2. Ensure all checks pass locally:
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm check:boundaries`
   - `pnpm test`
   - `pnpm build`
3. Follow [Conventional Commits](https://www.conventionalcommits.org/) for commit messages (e.g., `feat(core): ...`, `fix(react-native): ...`).
4. Never commit credentials, tokens, or proprietary assets.
