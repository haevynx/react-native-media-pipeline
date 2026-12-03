# Security Policy

## Supported Versions

`react-native-media-pipeline` is currently in public pre-release beta on npm. Security fixes are released on the latest active minor branch:

| Version      | Supported          | Notes                                                       |
| ------------ | ------------------ | ----------------------------------------------------------- |
| `0.5.x-beta` | Yes                | Active beta line (6 packages published with npm Provenance) |
| `0.4.x-beta` | Upgrade to `0.5.x` | Security fixes are delivered on the latest `0.5.x` line     |
| `< 0.4.0`    | No                 | Pre-public internal alpha snapshots                         |

## Security Design Principles

This library is designed around strict privacy and credential boundaries:

1. **Zero Secret Persistence:** `Authorization` headers, cookies, and short-lived presigned URLs are resolved dynamically at execution time via `resolveRequest` / `resolveHeaders` and are never stored in SQLite or Android `WorkManager` `Data`.
2. **Android Ephemeral Handoff (`0600`):** Background `WorkManager` tasks receive ephemeral headers via an owner-only (`0600`) app-private file that is deleted immediately upon worker start or cancellation.
3. **Automatic Redaction:** Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`) and URL query parameters (such as `?X-Amz-Signature=...`) are stripped from logs, diagnostics snapshots, error messages, and persisted response metadata.
4. **URI Validation:** Native file staging validates URI schemes and rejects path traversal (`..`).
5. **Transport Security:** Relies on platform TLS defaults (iOS App Transport Security and Android Network Security Config) without insecure TLS bypasses.
6. **Supply-Chain Provenance:** All public npm releases are built and signed on GitHub Actions with npm Provenance (`--provenance`).
7. **No Default Telemetry:** Zero outbound network calls are made other than to caller-configured destinations.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/haevynx/react-native-media-pipeline/security/advisories/new) on this repository. Include:

- A clear description of the vulnerability and affected package(s) or platform(s)
- Minimal steps to reproduce or a proof-of-concept
- Potential impact (e.g., credential exposure, path traversal, privilege escalation)

## Response SLA & Coordinated Disclosure

- **Initial acknowledgment:** within **72 hours**
- **Triage & severity assessment:** within **7 days**
- **Disclosure:** Once a fix is verified and published to npm, we coordinate public disclosure via a GitHub Security Advisory and release notes, crediting reporters who wish to be acknowledged.
