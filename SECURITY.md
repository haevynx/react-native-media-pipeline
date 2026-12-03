# Security Policy

## Supported Versions

`react-native-media-pipeline` is currently in pre-release (`v0.1.0-alpha` in development). Security fixes will be applied to the latest development branch and upcoming releases.

## Security Design Principles

This library is designed around strict privacy and credential boundaries:

1. **Zero Secret Persistence:** `Authorization` headers, cookies, and short-lived presigned URLs are resolved dynamically at execution time via `resolveRequest` and are never stored in SQLite.
2. **Automatic Redaction:** Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`) and URL query parameters are stripped from logs, diagnostics, error messages, and persisted response metadata.
3. **URI Validation:** Native file staging validates URI schemes and rejects path traversal (`..`).
4. **Transport Security:** Relies on platform TLS defaults (iOS App Transport Security and Android Network Security Config) without insecure TLS bypasses.
5. **No Default Telemetry:** Zero outbound network calls are made other than to caller-configured destinations.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report suspected vulnerabilities privately via GitHub Security Advisories on this repository. Include:

- A clear description of the vulnerability and affected package(s) or platform(s)
- Minimal steps to reproduce or a proof-of-concept
- Potential impact (e.g., credential exposure, path traversal, privilege escalation)

You can expect an initial acknowledgment within 72 hours and coordinated disclosure once a fix is ready.
