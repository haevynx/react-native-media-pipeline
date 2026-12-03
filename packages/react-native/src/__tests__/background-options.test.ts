import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  TurboModuleRegistry: {
    getEnforcing: vi.fn(() => ({})),
  },
}));

import { applyAndroidManifestPermissions, applyIosAppDelegateHook } from '../../plugin/src/index';
import { createMediaPipeline } from '../index';
import type { Spec as NativeMediaPipelineSpec } from '../specs/NativeMediaPipeline';

describe('v0.3 Beta background options & Expo Config Plugin', () => {
  it('forwards background options from createMediaPipeline to NativeMediaPipeline.startTransfer', async () => {
    const startTransfer = vi.fn().mockResolvedValue({ nativeTaskId: 'bg-task-1' });
    const jobs = new Map<string, Record<string, unknown>>();

    const mockNative: NativeMediaPipelineSpec = {
      getCapabilities: vi.fn().mockResolvedValue({
        platform: 'ios',
        osVersion: '18.0',
        supportsBackground: true,
        supportsPause: false,
        supportsMultipart: true,
        maxRecommendedConcurrency: 3,
      }),
      stageSourceFile: vi.fn().mockResolvedValue({
        workingUri: 'file:///app/staged/photo.jpg',
        sizeBytes: 1024,
      }),
      deleteWorkingFile: vi.fn().mockResolvedValue(undefined),
      storeInitialize: vi.fn().mockResolvedValue(undefined),
      storeInsertJobIfAbsent: vi.fn().mockImplementation(async (_p, jobJson) => {
        const job = JSON.parse(jobJson) as Record<string, unknown>;
        const id = String(job.id);
        if (jobs.has(id)) {
          return JSON.stringify({ inserted: false, job: jobs.get(id) });
        }
        jobs.set(id, job);
        return JSON.stringify({ inserted: true, job });
      }),
      storeUpdateJobStatus: vi.fn().mockImplementation(async (_p, updateJson) => {
        const update = JSON.parse(updateJson) as Record<string, unknown>;
        const id = String(update.id);
        const existing = jobs.get(id);
        if (!existing) return null;
        const merged = { ...existing, ...update };
        jobs.set(id, merged);
        return JSON.stringify(merged);
      }),
      storeGetJob: vi.fn().mockImplementation(async (_p, id) => {
        const existing = jobs.get(id);
        return existing ? JSON.stringify(existing) : null;
      }),
      storeListJobs: vi.fn().mockResolvedValue('[]'),
      storeDeleteJobs: vi.fn().mockResolvedValue(undefined),
      storeUpsertTransfer: vi.fn().mockResolvedValue(undefined),
      storeGetLatestTransferForJob: vi.fn().mockResolvedValue(null),
      storeListTransfersForPipeline: vi.fn().mockResolvedValue('[]'),
      storeRecordAttempt: vi.fn().mockResolvedValue(undefined),
      storeListAttemptsForJob: vi.fn().mockResolvedValue('[]'),
      storePrune: vi.fn().mockResolvedValue(0),
      startTransfer,
      cancelTransfer: vi.fn().mockResolvedValue(undefined),
      getActiveTransfers: vi.fn().mockResolvedValue([]),
      onTransferProgress: vi.fn().mockReturnValue({ remove: vi.fn() }),
      onTransferStateChange: vi.fn().mockReturnValue({ remove: vi.fn() }),
      onStorageRecovered: vi.fn().mockReturnValue({ remove: vi.fn() }),
    };

    const pipeline = createMediaPipeline({
      nativeModule: mockNative,
      background: {
        enabled: true,
        iosDiscretionary: true,
        androidNotification: {
          channelId: 'media_uploads',
          title: 'Uploading media',
          text: 'Transfer running in background',
        },
      },
    });

    await pipeline.initialize();
    await pipeline.enqueue({
      id: 'bg-job-1',
      source: { uri: 'file:///docs/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg' },
      destination: { url: 'https://upload.example.com' },
      stagingMode: 'never',
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(startTransfer).toHaveBeenCalledTimes(1);
    const req = startTransfer.mock.calls[0]?.[1];
    expect(req.background).toBe(true);
    expect(req.iosDiscretionary).toBe(true);
    expect(req.androidNotificationChannelId).toBe('media_uploads');
    expect(req.androidNotificationTitle).toBe('Uploading media');
    expect(req.androidNotificationText).toBe('Transfer running in background');

    await pipeline.dispose();
  });

  it('Expo plugin adds Android FOREGROUND_SERVICE_DATA_SYNC when enableBackgroundModes is true and wires MediaPipelineBackgroundHandler on iOS', () => {
    const manifest = applyAndroidManifestPermissions(
      { manifest: { 'uses-permission': [] } },
      { enableBackgroundModes: true },
    );
    const perms = (manifest.manifest['uses-permission'] ?? []).map((p) => p.$?.['android:name']);
    expect(perms).toContain('android.permission.FOREGROUND_SERVICE');
    expect(perms).toContain('android.permission.FOREGROUND_SERVICE_DATA_SYNC');

    const swiftSource = 'public class AppDelegate: ExpoAppDelegate {\n}\n';
    const patched = applyIosAppDelegateHook(swiftSource, 'swift');
    expect(patched).toContain(
      'MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession',
    );
    // Idempotent on second pass
    expect(applyIosAppDelegateHook(patched, 'swift')).toBe(patched);
  });
});
