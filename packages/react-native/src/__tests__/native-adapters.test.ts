import type { MediaAttemptRecord, MediaJob, MediaTransferRecord } from '@rn-media-pipeline/core';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const {
  mockNativeModule,
  resetMockNativeModule,
  emitTransferProgress,
  emitTransferStateChange,
  emitStorageRecovered,
} = vi.hoisted(() => {
  type Listener<T> = (event: T) => void;

  const progressListeners = new Set<Listener<Record<string, unknown>>>();
  const stateChangeListeners = new Set<Listener<Record<string, unknown>>>();
  const storageRecoveredListeners = new Set<Listener<Record<string, unknown>>>();

  const jobsByPipeline = new Map<string, Map<string, MediaJob>>();
  const transfersByPipeline = new Map<string, Map<string, MediaTransferRecord[]>>();
  const attemptsByPipeline = new Map<string, Map<string, MediaAttemptRecord[]>>();
  let taskCounter = 0;

  function getPipelineJobs(pipelineId: string): Map<string, MediaJob> {
    let map = jobsByPipeline.get(pipelineId);
    if (!map) {
      map = new Map();
      jobsByPipeline.set(pipelineId, map);
    }
    return map;
  }

  const mock = {
    getCapabilities: vi.fn(async () => ({
      platform: 'ios',
      osVersion: '18.0',
      supportsBackground: true,
      supportsPause: false,
      supportsMultipart: true,
      maxRecommendedConcurrency: 3,
    })),

    stageSourceFile: vi.fn(async (pipelineId: string, jobId: string, sourceUri: string) => ({
      workingUri: `file:///app/working/${pipelineId}/${jobId}/${sourceUri.split('/').pop() ?? 'file'}`,
      sizeBytes: 2048,
    })),

    deleteWorkingFile: vi.fn(async (_workingUri: string) => {}),

    storeInitialize: vi.fn(async (_pipelineId: string, _configJson: string) => {}),

    storeInsertJobIfAbsent: vi.fn(async (pipelineId: string, jobJson: string) => {
      const job = JSON.parse(jobJson) as MediaJob;
      const map = getPipelineJobs(pipelineId);
      const existing = map.get(job.id);
      if (existing) {
        return JSON.stringify({ inserted: false, job: existing });
      }
      map.set(job.id, job);
      return JSON.stringify({ inserted: true, job });
    }),

    storeUpdateJobStatus: vi.fn(async (pipelineId: string, updateJson: string) => {
      const update = JSON.parse(updateJson) as {
        id: string;
        status: MediaJob['status'];
        workingUri?: string | null;
        preparedSizeBytes?: number;
        attemptCount?: number;
        nextAttemptAt?: number | null;
        lastErrorCode?: MediaJob['lastErrorCode'] | null;
        lastErrorMessageSafe?: string | null;
        updatedAt: number;
      };
      const map = getPipelineJobs(pipelineId);
      const existing = map.get(update.id);
      if (!existing) {
        return null;
      }
      const next: MediaJob = {
        ...existing,
        status: update.status,
        updatedAt: update.updatedAt,
      };
      if (update.workingUri === null) {
        delete next.workingUri;
      } else if (update.workingUri !== undefined) {
        next.workingUri = update.workingUri;
      }
      if (update.preparedSizeBytes !== undefined) {
        next.preparedSizeBytes = update.preparedSizeBytes;
      }
      if (update.attemptCount !== undefined) {
        next.attemptCount = update.attemptCount;
      }
      if (update.nextAttemptAt === null) {
        delete next.nextAttemptAt;
      } else if (update.nextAttemptAt !== undefined) {
        next.nextAttemptAt = update.nextAttemptAt;
      }
      if (update.lastErrorCode === null) {
        delete next.lastErrorCode;
      } else if (update.lastErrorCode !== undefined) {
        next.lastErrorCode = update.lastErrorCode;
      }
      if (update.lastErrorMessageSafe === null) {
        delete next.lastErrorMessageSafe;
      } else if (update.lastErrorMessageSafe !== undefined) {
        next.lastErrorMessageSafe = update.lastErrorMessageSafe;
      }
      map.set(update.id, next);
      return JSON.stringify(next);
    }),

    storeGetJob: vi.fn(async (pipelineId: string, id: string) => {
      const job = getPipelineJobs(pipelineId).get(id);
      return job ? JSON.stringify(job) : null;
    }),

    storeListJobs: vi.fn(async (pipelineId: string, filterJson: string) => {
      const filter = JSON.parse(filterJson) as {
        statuses?: MediaJob['status'][];
        limit?: number;
        offset?: number;
      };
      let jobs = [...getPipelineJobs(pipelineId).values()];
      if (filter.statuses && filter.statuses.length > 0) {
        const set = new Set(filter.statuses);
        jobs = jobs.filter((j) => set.has(j.status));
      }
      if (filter.offset !== undefined) {
        jobs = jobs.slice(filter.offset);
      }
      if (filter.limit !== undefined) {
        jobs = jobs.slice(0, filter.limit);
      }
      return JSON.stringify(jobs);
    }),

    storeDeleteJobs: vi.fn(async (pipelineId: string, ids: ReadonlyArray<string>) => {
      const map = getPipelineJobs(pipelineId);
      for (const id of ids) {
        map.delete(id);
      }
    }),

    storeUpsertTransfer: vi.fn(async (pipelineId: string, transferJson: string) => {
      const transfer = JSON.parse(transferJson) as MediaTransferRecord;
      let byJob = transfersByPipeline.get(pipelineId);
      if (!byJob) {
        byJob = new Map();
        transfersByPipeline.set(pipelineId, byJob);
      }
      const list = byJob.get(transfer.jobId) ?? [];
      const idx = list.findIndex((t) => t.id === transfer.id);
      if (idx >= 0) {
        list[idx] = transfer;
      } else {
        list.push(transfer);
      }
      byJob.set(transfer.jobId, list);
    }),

    storeGetLatestTransferForJob: vi.fn(async (pipelineId: string, jobId: string) => {
      const list = transfersByPipeline.get(pipelineId)?.get(jobId) ?? [];
      const latest = list[list.length - 1];
      return latest ? JSON.stringify(latest) : null;
    }),

    storeListTransfersForPipeline: vi.fn(async (pipelineId: string) => {
      const byJob = transfersByPipeline.get(pipelineId);
      if (!byJob) {
        return JSON.stringify([]);
      }
      const all: MediaTransferRecord[] = [];
      for (const list of byJob.values()) {
        all.push(...list);
      }
      return JSON.stringify(all);
    }),

    storeRecordAttempt: vi.fn(async (pipelineId: string, attemptJson: string) => {
      const attempt = JSON.parse(attemptJson) as MediaAttemptRecord;
      let byJob = attemptsByPipeline.get(pipelineId);
      if (!byJob) {
        byJob = new Map();
        attemptsByPipeline.set(pipelineId, byJob);
      }
      const list = byJob.get(attempt.jobId) ?? [];
      list.push(attempt);
      byJob.set(attempt.jobId, list);
    }),

    storeListAttemptsForJob: vi.fn(async (pipelineId: string, jobId: string) => {
      const list = attemptsByPipeline.get(pipelineId)?.get(jobId) ?? [];
      return JSON.stringify(list);
    }),

    storePrune: vi.fn(async (_pipelineId: string, _retentionJson: string, _nowMs: number) => 0),

    startTransfer: vi.fn(async (pipelineId: string, _request: Record<string, unknown>) => {
      taskCounter += 1;
      return { nativeTaskId: `native-task-${pipelineId}-${taskCounter}` };
    }),

    cancelTransfer: vi.fn(async (_pipelineId: string, _nativeTaskId: string) => {}),

    getActiveTransfers: vi.fn(
      async (_pipelineId: string): Promise<Array<Record<string, unknown>>> => [],
    ),

    onTransferProgress: vi.fn((listener: Listener<Record<string, unknown>>) => {
      progressListeners.add(listener);
      return {
        remove: () => {
          progressListeners.delete(listener);
        },
      };
    }),

    onTransferStateChange: vi.fn((listener: Listener<Record<string, unknown>>) => {
      stateChangeListeners.add(listener);
      return {
        remove: () => {
          stateChangeListeners.delete(listener);
        },
      };
    }),

    onStorageRecovered: vi.fn((listener: Listener<Record<string, unknown>>) => {
      storageRecoveredListeners.add(listener);
      return {
        remove: () => {
          storageRecoveredListeners.delete(listener);
        },
      };
    }),
  };

  function reset(): void {
    jobsByPipeline.clear();
    transfersByPipeline.clear();
    attemptsByPipeline.clear();
    progressListeners.clear();
    stateChangeListeners.clear();
    storageRecoveredListeners.clear();
    taskCounter = 0;
    vi.clearAllMocks();
  }

  return {
    mockNativeModule: mock,
    resetMockNativeModule: reset,
    emitTransferProgress: (event: Record<string, unknown>) => {
      for (const listener of [...progressListeners]) {
        listener(event);
      }
    },
    emitTransferStateChange: (event: Record<string, unknown>) => {
      for (const listener of [...stateChangeListeners]) {
        listener(event);
      }
    },
    emitStorageRecovered: (event: Record<string, unknown>) => {
      for (const listener of [...storageRecoveredListeners]) {
        listener(event);
      }
    },
  };
});

vi.mock('react-native', () => ({
  TurboModuleRegistry: {
    get: vi.fn(() => mockNativeModule),
    getEnforcing: vi.fn(() => mockNativeModule),
  },
}));

import {
  createMediaPipeline,
  DEFAULT_PIPELINE_ID,
  MediaPipelineError,
  NativeFileStager,
  NativeHttpTransport,
  NativeSQLiteStorage,
} from '../index';

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('react-native-media-pipeline native adapters and entrypoint', () => {
  beforeEach(() => {
    resetMockNativeModule();
  });

  test('createMediaPipeline() wires NativeSQLiteStorage, NativeHttpTransport, and NativeFileStager by default', async () => {
    const pipeline = createMediaPipeline();
    expect(pipeline.pipelineId).toBe(DEFAULT_PIPELINE_ID);

    const report = await pipeline.initialize();
    expect(report.pipelineId).toBe(DEFAULT_PIPELINE_ID);
    expect(mockNativeModule.storeInitialize).toHaveBeenCalledWith(
      DEFAULT_PIPELINE_ID,
      expect.any(String),
    );
    expect(mockNativeModule.onTransferProgress).toHaveBeenCalledTimes(1);
    expect(mockNativeModule.onTransferStateChange).toHaveBeenCalledTimes(1);

    const capabilities = await pipeline.getCapabilities();
    expect(mockNativeModule.getCapabilities).toHaveBeenCalledTimes(1);
    expect(capabilities.platform).toBe('ios');
    expect(capabilities.supportsBackground).toBe(true);

    const job = await pipeline.enqueue({
      id: 'job-default-1',
      source: {
        uri: 'content://media/external/images/media/42',
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
      },
      destination: {
        url: 'https://upload.example.com/media',
        method: 'PUT',
        uploadType: 'binary',
      },
    });

    await flushMicrotasks();

    // NativeFileStager was wired by default for content:// URI
    expect(mockNativeModule.stageSourceFile).toHaveBeenCalledWith(
      DEFAULT_PIPELINE_ID,
      'job-default-1',
      'content://media/external/images/media/42',
    );
    expect(job.workingUri).toContain('job-default-1');

    // NativeSQLiteStorage persisted the job
    expect(mockNativeModule.storeInsertJobIfAbsent).toHaveBeenCalledWith(
      DEFAULT_PIPELINE_ID,
      expect.any(String),
    );

    // NativeHttpTransport dispatched startTransfer
    expect(mockNativeModule.startTransfer).toHaveBeenCalledWith(
      DEFAULT_PIPELINE_ID,
      expect.objectContaining({
        jobId: 'job-default-1',
        fileUri: job.workingUri,
        url: 'https://upload.example.com/media',
        method: 'PUT',
        uploadType: 'binary',
        captureResponse: false,
      }),
    );

    await pipeline.dispose();
  });

  test('scopes every NativeMediaPipeline call and event subscription by pipelineId', async () => {
    const pipelineA = createMediaPipeline({ pipelineId: 'chat-uploads' });
    const pipelineB = createMediaPipeline({ pipelineId: 'story-uploads' });

    await pipelineA.initialize();
    await pipelineB.initialize();

    expect(mockNativeModule.storeInitialize).toHaveBeenCalledWith(
      'chat-uploads',
      expect.any(String),
    );
    expect(mockNativeModule.storeInitialize).toHaveBeenCalledWith(
      'story-uploads',
      expect.any(String),
    );

    const progressA: Array<{ pipelineId: string; jobId: string; bytesSent: number }> = [];
    const progressB: Array<{ pipelineId: string; jobId: string; bytesSent: number }> = [];
    const completedA: string[] = [];
    const completedB: string[] = [];

    pipelineA.on('progress', (e) => progressA.push(e));
    pipelineB.on('progress', (e) => progressB.push(e));
    pipelineA.on('completed', (e) => completedA.push(e.job.id));
    pipelineB.on('completed', (e) => completedB.push(e.job.id));

    await pipelineA.enqueue({
      id: 'job-a',
      source: {
        uri: 'file:///var/mobile/Documents/a.jpg',
        fileName: 'a.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 500,
      },
      destination: { url: 'https://upload.example.com/a' },
    });

    await pipelineB.enqueue({
      id: 'job-b',
      source: {
        uri: 'file:///var/mobile/Documents/b.jpg',
        fileName: 'b.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 500,
      },
      destination: { url: 'https://upload.example.com/b' },
    });

    await flushMicrotasks();

    expect(mockNativeModule.startTransfer).toHaveBeenCalledWith(
      'chat-uploads',
      expect.objectContaining({ jobId: 'job-a' }),
    );
    expect(mockNativeModule.startTransfer).toHaveBeenCalledWith(
      'story-uploads',
      expect.objectContaining({ jobId: 'job-b' }),
    );

    // Emit progress for pipelineA only; pipelineB must NOT receive it
    emitTransferProgress({
      pipelineId: 'chat-uploads',
      jobId: 'job-a',
      nativeTaskId: 'native-task-chat-uploads-1',
      bytesSent: 250,
      totalBytes: 500,
    });

    expect(progressA).toHaveLength(1);
    expect(progressA[0]?.pipelineId).toBe('chat-uploads');
    expect(progressB).toHaveLength(0);

    // Emit state change for pipelineB only; pipelineA must NOT complete
    emitTransferStateChange({
      pipelineId: 'story-uploads',
      jobId: 'job-b',
      nativeTaskId: 'native-task-story-uploads-2',
      status: 'completed',
      httpStatus: 201,
    });

    await flushMicrotasks();

    expect(completedA).toHaveLength(0);
    expect(completedB).toEqual(['job-b']);

    // Verify storage recovery event subscription is also scoped by pipelineId
    const storage = new NativeSQLiteStorage();
    const recoveredA: string[] = [];
    const unsub = storage.onStorageRecovered('chat-uploads', (e) => recoveredA.push(e.reason));

    emitStorageRecovered({ pipelineId: 'story-uploads', reason: 'corrupt-db-b' });
    emitStorageRecovered({ pipelineId: 'chat-uploads', reason: 'corrupt-db-a' });

    expect(recoveredA).toEqual(['corrupt-db-a']);
    unsub();

    await pipelineA.dispose();
    await pipelineB.dispose();
  });

  test('auto-sets captureResponse: true on startTransfer when verifyResponse is configured', async () => {
    const verifySpy = vi.fn(async () => {});
    const pipeline = createMediaPipeline({
      pipelineId: 'verified-pipeline',
      verifyResponse: verifySpy,
    });

    await pipeline.initialize();

    await pipeline.enqueue({
      id: 'job-verify-1',
      source: {
        uri: 'file:///var/mobile/Documents/video.mp4',
        fileName: 'video.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 4096,
      },
      destination: { url: 'https://upload.example.com/video' },
    });

    await flushMicrotasks();

    expect(mockNativeModule.startTransfer).toHaveBeenCalledWith(
      'verified-pipeline',
      expect.objectContaining({
        jobId: 'job-verify-1',
        captureResponse: true,
      }),
    );

    emitTransferStateChange({
      pipelineId: 'verified-pipeline',
      jobId: 'job-verify-1',
      nativeTaskId: 'native-task-verified-pipeline-1',
      status: 'completed',
      httpStatus: 200,
      responseHeadersJson: JSON.stringify({ 'x-upload-id': 'abc-123' }),
      responseBody: '{"ok":true}',
    });

    await flushMicrotasks();

    expect(verifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        httpStatus: 200,
        headers: { 'x-upload-id': 'abc-123' },
        body: '{"ok":true}',
      }),
    );

    await pipeline.dispose();
  });

  test('stagingMode auto stages content:// and temp paths, skips durable file:// paths; always/never respected', async () => {
    const pipeline = createMediaPipeline({ pipelineId: 'staging-test', stagingMode: 'auto' });

    // 1. auto + content:// -> staged
    await pipeline.enqueue({
      id: 'stage-content',
      source: {
        uri: 'content://com.android.providers.media.documents/document/image%3A1',
        fileName: 'c.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/1' },
    });
    expect(mockNativeModule.stageSourceFile).toHaveBeenCalledWith(
      'staging-test',
      'stage-content',
      'content://com.android.providers.media.documents/document/image%3A1',
    );

    // 2. auto + temp path -> staged
    await pipeline.enqueue({
      id: 'stage-tmp',
      source: {
        uri: 'file:///var/mobile/Containers/Data/Application/ABC/tmp/capture.jpg',
        fileName: 'capture.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/2' },
    });
    expect(mockNativeModule.stageSourceFile).toHaveBeenCalledWith(
      'staging-test',
      'stage-tmp',
      'file:///var/mobile/Containers/Data/Application/ABC/tmp/capture.jpg',
    );

    // 3. auto + durable file:// path -> NOT staged
    mockNativeModule.stageSourceFile.mockClear();
    await pipeline.enqueue({
      id: 'stage-durable',
      source: {
        uri: 'file:///var/mobile/Documents/media/durable.jpg',
        fileName: 'durable.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/3' },
    });
    expect(mockNativeModule.stageSourceFile).not.toHaveBeenCalled();

    // 4. always + durable file:// path -> staged
    await pipeline.enqueue({
      id: 'stage-always',
      stagingMode: 'always',
      source: {
        uri: 'file:///var/mobile/Documents/media/always.jpg',
        fileName: 'always.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/4' },
    });
    expect(mockNativeModule.stageSourceFile).toHaveBeenCalledWith(
      'staging-test',
      'stage-always',
      'file:///var/mobile/Documents/media/always.jpg',
    );

    // 5. never + content:// -> NOT staged
    mockNativeModule.stageSourceFile.mockClear();
    await pipeline.enqueue({
      id: 'stage-never',
      stagingMode: 'never',
      source: {
        uri: 'content://media/external/images/media/99',
        fileName: 'never.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/5' },
    });
    expect(mockNativeModule.stageSourceFile).not.toHaveBeenCalled();

    await pipeline.dispose();
  });

  test('zero secret persistence: resolved headers and fields are passed in-memory to startTransfer and never stored in SQLite', async () => {
    const pipeline = createMediaPipeline({
      pipelineId: 'secrets-test',
      resolveRequest: async () => ({
        url: 'https://s3.example.com/upload?X-Amz-Signature=supersecret',
        method: 'POST',
        headers: { Authorization: 'Bearer top-secret-token' },
        fields: { policy: 'secret-policy' },
      }),
    });

    await pipeline.initialize();

    await pipeline.enqueue({
      id: 'job-secret-1',
      source: {
        uri: 'file:///var/mobile/Documents/doc.pdf',
        fileName: 'doc.pdf',
        mimeType: 'application/pdf',
      },
      destination: {
        uploadType: 'multipart',
        fieldName: 'file',
      },
    });

    await flushMicrotasks();

    // startTransfer receives the resolved request in memory
    expect(mockNativeModule.startTransfer).toHaveBeenCalledWith(
      'secrets-test',
      expect.objectContaining({
        jobId: 'job-secret-1',
        url: 'https://s3.example.com/upload?X-Amz-Signature=supersecret',
        method: 'POST',
        uploadType: 'multipart',
        fieldName: 'file',
        headersJson: JSON.stringify({ Authorization: 'Bearer top-secret-token' }),
        fieldsJson: JSON.stringify({ policy: 'secret-policy' }),
      }),
    );

    // Verify NO SQLite call ever received the token, signature, or policy
    const allStorageCalls = [
      ...mockNativeModule.storeInsertJobIfAbsent.mock.calls,
      ...mockNativeModule.storeUpdateJobStatus.mock.calls,
      ...mockNativeModule.storeUpsertTransfer.mock.calls,
      ...mockNativeModule.storeRecordAttempt.mock.calls,
    ];
    const serialized = JSON.stringify(allStorageCalls);
    expect(serialized).not.toContain('top-secret-token');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('secret-policy');

    await pipeline.dispose();
  });

  test('NativeFileStager and NativeHttpTransport map cancel, deleteWorkingFile, and getActiveTransfers', async () => {
    const stager = new NativeFileStager();
    await stager.deleteWorkingFile('file:///app/working/tmp.bin');
    expect(mockNativeModule.deleteWorkingFile).toHaveBeenCalledWith('file:///app/working/tmp.bin');

    mockNativeModule.getActiveTransfers.mockResolvedValueOnce([
      {
        pipelineId: 'p1',
        jobId: 'j1',
        nativeTaskId: 't1',
        nativeStatus: 'running',
        bytesSent: 100,
        totalBytes: 200,
        httpStatus: 200,
        responseHeadersJson: JSON.stringify({ etag: '"xyz"' }),
      },
    ]);

    const transport = new NativeHttpTransport({ pipelineId: 'p1' });
    const active = await transport.getActiveTransfers('p1');
    expect(active).toEqual([
      {
        pipelineId: 'p1',
        jobId: 'j1',
        nativeTaskId: 't1',
        nativeStatus: 'running',
        bytesSent: 100,
        totalBytes: 200,
        httpStatus: 200,
        responseHeadersSafe: { etag: '"xyz"' },
      },
    ]);

    await transport.cancel('p1', 't1');
    expect(mockNativeModule.cancelTransfer).toHaveBeenCalledWith('p1', 't1');
  });

  test('re-exports @rn-media-pipeline/core error classes and constants', () => {
    const err = new MediaPipelineError({ code: 'INVALID_SOURCE', message: 'bad uri' });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('INVALID_SOURCE');
    expect(DEFAULT_PIPELINE_ID).toBe('default');
  });
});
