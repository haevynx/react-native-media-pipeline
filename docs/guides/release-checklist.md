# Maintainer Release Checklist

Publishing to npm is always human-approved. Complete these steps before running the manual release workflow (`.github/workflows/release.yml`):

## 1. One-Time npm Setup

- [ ] Create the `@rn-media-pipeline` organization on npmjs.com (or verify scope availability).
- [ ] Verify `react-native-media-pipeline` package name availability on npmjs.com.
- [ ] Configure npm Trusted Publishing (OIDC provenance) or add a granular `NPM_TOKEN` secret to GitHub repository settings (`Settings -> Secrets and variables -> Actions`).

## 2. Physical Device Verification (Required Before `beta` / `1.0`)

- [ ] Run `npx expo prebuild --clean` in an Expo SDK ≥ 52 host app referencing `react-native-media-pipeline`.
- [ ] Build & run on physical iPhone (iOS ≥ 15.1): verify enqueue, progress, cancel, retry, image EXIF strip, background upload while locked, and app restart reconciliation.
- [ ] Build & run on physical Android device (API 24+ and API 34+): verify `content://` staging, foreground service notification, WorkManager background upload, and restart reconciliation.

## 3. Publish via Protected GitHub Workflow

1. Open **Actions → Release (Manual Approval) → Run workflow**.
2. First run with `dist_tag: beta` and **`dry_run: true`** to inspect packed files and verify all gates pass.
3. Review the dry-run tarball file lists (ensure `dist/`, `ios/`, `android/`, `app.plugin.js`, `plugin/build/`, `.podspec`, and `LICENSE` are included, and no test artifacts or secrets are bundled).
4. Re-run with **`dry_run: false`** to publish with `--provenance`.
5. Tag and create a GitHub Release with changelog notes.
