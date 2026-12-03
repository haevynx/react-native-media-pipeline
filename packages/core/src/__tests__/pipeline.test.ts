import {
  FakeClock,
  FaultInjectionTransport,
  MemoryStorageAdapter,
} from '@rn-media-pipeline/testing';
import { describe, expect, test, vi } from 'vitest';
import type { FileStagerAdapter } from '../adapters';
import { MediaPipelineError } from '../errors';
import { createCorePipeline } from '../pipeline';
import type { MediaJob } from '../types';
import { DEFAULT_PIPELINE_ID } from '../types';

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('MediaPipeline orchestrator', () => {
  test('enqueue() with duplicate caller-supplied id returns existing job as no-op without overwriting', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({
      clock,
      defaultScenario: { type: 'hang' },
    });

    const pipeline = createCorePipeline({
      storage,
      transport,
      clock,
    });

    await pipeline.initialize();

    const enqueuedIds: string[] = [];
    pipeline.on('enqueued', (e) => enqueuedIds.push(e.job.id));

    const first = await pipeline.enqueue({
      id: 'idempotent-1',
      source: {
        uri: 'file:///photos/original.jpg',
        fileName: 'original.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: 'https://upload.example.com/media',
      },
      metadata: { claimId: 'CLM-1' },
    });

    const duplicate = await pipeline.enqueue({
      id: 'idempotent-1',
      source: {
        uri: 'file:///photos/different.jpg',
        fileName: 'different.jpg',
        mimeType: 'image/png',
      },
      destination: {
        url: 'https://upload.example.com/other',
      },
      metadata: { claimId: 'CLM-OVERWRITE' },
    });

    expect(duplicate.id).toBe(first.id);
    expect(duplicate.source.fileName).toBe('original.jpg');
    expect(duplicate.metadata).toEqual({ claimId: 'CLM-1' });
    expect(enqueuedIds).toEqual(['idempotent-1']);

    await pipeline.dispose();
  });

  test('enqueue() rejects ph:// and path traversal ../ URIs with INVALID_SOURCE before DB insert', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const stager: FileStagerAdapter = {
      stageSourceFile: vi.fn(),
      deleteWorkingFile: vi.fn(),
    };

    const pipeline = createCorePipeline({
      storage,
      transport,
      stager,
      clock,
    });

    await pipeline.initialize();

    const invalidUris = [
      'ph://ED7AC36B-A150-4C38-BB8C-B6D696F4F2ED/L0/001',
      'PH://upper-case-photokit/L0/001',
      'file:///var/mobile/../../etc/passwd',
      'file:///tmp/%2e%2e/secret.txt',
      '../relative/traversal.jpg',
    ];

    for (const uri of invalidUris) {
      let caught: unknown;
      try {
        await pipeline.enqueue({
          source: {
            uri,
            fileName: 'bad.jpg',
            mimeType: 'image/jpeg',
          },
          destination: {
            url: 'https://upload.example.com/media',
          },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(MediaPipelineError);
      expect((caught as MediaPipelineError).code).toBe('INVALID_SOURCE');
    }

    // Nothing should have been staged or inserted into storage
    expect(stager.stageSourceFile).not.toHaveBeenCalled();
    expect(await storage.listJobs(DEFAULT_PIPELINE_ID)).toEqual([]);

    await pipeline.dispose();
  });

  test('resolveRequest supplies dynamic URL, Authorization header, and multipart fields without persisting them to storage', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({
      clock,
      defaultScenario: { type: 'succeed', httpStatus: 200, progressSteps: [1], stepDelayMs: 10 },
    });

    const pipeline = createCorePipeline({
      storage,
      transport,
      clock,
      resolveRequest: async (job) => ({
        url: `https://s3.example.com/uploads/${job.id}?X-Amz-Signature=super-secret-sig`,
        method: 'POST',
        headers: {
          Authorization: 'Bearer super-secret-jwt',
        },
        fields: {
          key: `media/${job.id}.jpg`,
          policy: 'base64-secret-policy',
        },
      }),
    });

    await pipeline.initialize();

    // destination.url is intentionally omitted because resolveRequest is configured
    const job = await pipeline.enqueue({
      id: 'job-s3',
      source: {
        uri: 'file:///photos/claim.jpg',
        fileName: 'claim.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        uploadType: 'multipart',
        fieldName: 'file',
      },
    });

    await flushMicrotasks();

    const uploads = transport.getRecordedUploads();
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.request).toEqual({
      url: 'https://s3.example.com/uploads/job-s3?X-Amz-Signature=super-secret-sig',
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-jwt',
      },
      fields: {
        key: 'media/job-s3.jpg',
        policy: 'base64-secret-policy',
      },
    });

    // Advance clock to finish upload
    clock.advanceBy(50);
    await flushMicrotasks();

    const persisted = await storage.getJob(DEFAULT_PIPELINE_ID, job.id);
    expect(persisted?.status).toBe('completed');
    const serialized = JSON.stringify(persisted);
    expect(serialized).not.toContain('super-secret-sig');
    expect(serialized).not.toContain('super-secret-jwt');
    expect(serialized).not.toContain('base64-secret-policy');
    expect(persisted?.destination.url).toBeUndefined();

    await pipeline.dispose();
  });

  test('ignores late progress and duplicate completed events after job reaches cancelled or completed', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });

    // Job 1: delayed duplicate completion
    transport.setScenarioForJob('job-dup', {
      type: 'delayed_duplicate',
      httpStatus: 200,
      firstDelayMs: 10,
      duplicateDelayMs: 50,
    });

    // Job 2: hang so we can cancel it, then emit late progress & completed
    transport.setScenarioForJob('job-cancel', {
      type: 'hang',
    });

    const pipeline = createCorePipeline({
      storage,
      transport,
      clock,
    });

    await pipeline.initialize();

    const completedEvents: string[] = [];
    const progressEvents: Array<{ jobId: string; bytesSent: number }> = [];
    pipeline.on('completed', (e) => completedEvents.push(e.job.id));
    pipeline.on('progress', (e) => progressEvents.push({ jobId: e.jobId, bytesSent: e.bytesSent }));

    await pipeline.enqueue({
      id: 'job-dup',
      source: {
        uri: 'file:///photos/dup.jpg',
        fileName: 'dup.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });

    await pipeline.enqueue({
      id: 'job-cancel',
      source: {
        uri: 'file:///photos/cancel.jpg',
        fileName: 'cancel.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });

    await flushMicrotasks();

    // Complete job-dup first
    clock.advanceBy(15);
    await flushMicrotasks();
    expect(completedEvents).toEqual(['job-dup']);

    // Cancel job-cancel
    await pipeline.cancel('job-cancel');
    await flushMicrotasks();
    expect((await pipeline.getJob('job-cancel'))?.status).toBe('cancelled');

    // Trigger delayed duplicate completion for job-dup
    clock.advanceBy(60);
    await flushMicrotasks();

    // Emit late progress & completed manually for both terminal jobs
    transport.emitProgress({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-dup',
      nativeTaskId: 'fault-task-1',
      bytesSent: 500,
      totalBytes: 1_000,
    });
    transport.emitProgress({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-cancel',
      nativeTaskId: 'fault-task-2',
      bytesSent: 750,
      totalBytes: 1_000,
    });
    transport.emitStateChange({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-cancel',
      nativeTaskId: 'fault-task-2',
      status: 'completed',
      httpStatus: 200,
    });

    await flushMicrotasks();

    expect(completedEvents).toEqual(['job-dup']);
    expect(progressEvents).toEqual([]);
    expect((await pipeline.getJob('job-dup'))?.status).toBe('completed');
    expect((await pipeline.getJob('job-cancel'))?.status).toBe('cancelled');

    await pipeline.dispose();
  });

  test('dispose() detaches listeners without cancelling active native transfers unless cancelActive: true', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({
      clock,
      defaultScenario: { type: 'hang' },
    });

    // Pipeline 1: default dispose() leaves active native transfer running
    const pipeline1 = createCorePipeline({
      pipelineId: 'p1',
      storage,
      transport,
      clock,
    });
    await pipeline1.initialize();

    const p1Progress: number[] = [];
    pipeline1.on('progress', (e) => p1Progress.push(e.bytesSent));

    await pipeline1.enqueue({
      id: 'active-1',
      source: {
        uri: 'file:///photos/active-1.jpg',
        fileName: 'active-1.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });
    await flushMicrotasks();

    await pipeline1.dispose();

    expect(transport.getCancelledTaskIds()).toEqual([]);

    // Emitting transport progress after dispose should NOT reach detached JS listeners
    transport.emitProgress({
      pipelineId: 'p1',
      jobId: 'active-1',
      nativeTaskId: 'fault-task-1',
      bytesSent: 500,
      totalBytes: 1_000,
    });
    expect(p1Progress).toEqual([]);

    // Pipeline 2: dispose({ cancelActive: true }) cancels active native transfer
    const pipeline2 = createCorePipeline({
      pipelineId: 'p2',
      storage,
      transport,
      clock,
    });
    await pipeline2.initialize();

    await pipeline2.enqueue({
      id: 'active-2',
      source: {
        uri: 'file:///photos/active-2.jpg',
        fileName: 'active-2.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });
    await flushMicrotasks();

    await pipeline2.dispose({ cancelActive: true });

    expect(transport.getCancelledTaskIds()).toEqual(['fault-task-2']);
  });

  test('initialize() prunes completed jobs older than 7 days or exceeding 500 records', async () => {
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;
    const now = 10 * SEVEN_DAYS_MS;
    const clock = new FakeClock(now);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });

    const makeCompletedJob = (id: string, updatedAt: number): MediaJob => ({
      id,
      pipelineId: DEFAULT_PIPELINE_ID,
      status: 'completed',
      priority: 0,
      source: {
        uri: `file:///photos/${id}.jpg`,
        fileName: `${id}.jpg`,
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
      attemptCount: 1,
      createdAt: updatedAt,
      updatedAt,
    });

    // 2 expired jobs (> 7 days old)
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeCompletedJob('expired-1', now - SEVEN_DAYS_MS - 1_000),
    );
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeCompletedJob('expired-2', now - SEVEN_DAYS_MS - 5_000),
    );

    // 505 recent completed jobs (within 7 days) -> 5 oldest should be pruned to cap at 500
    for (let i = 0; i < 505; i += 1) {
      await storage.insertJobIfAbsent(
        DEFAULT_PIPELINE_ID,
        makeCompletedJob(`recent-${String(i).padStart(3, '0')}`, now - 600_000 + i * 1_000),
      );
    }

    const pipeline = createCorePipeline({
      storage,
      transport,
      clock,
    });

    const report = await pipeline.initialize();

    expect(report.prunedJobs).toBe(7);
    const remaining = await storage.listJobs(DEFAULT_PIPELINE_ID, { statuses: ['completed'] });
    expect(remaining).toHaveLength(500);
    expect(await storage.getJob(DEFAULT_PIPELINE_ID, 'expired-1')).toBeNull();
    expect(await storage.getJob(DEFAULT_PIPELINE_ID, 'expired-2')).toBeNull();
    expect(await storage.getJob(DEFAULT_PIPELINE_ID, 'recent-000')).toBeNull();
    expect(await storage.getJob(DEFAULT_PIPELINE_ID, 'recent-004')).toBeNull();
    expect(await storage.getJob(DEFAULT_PIPELINE_ID, 'recent-005')).not.toBeNull();

    await pipeline.dispose();
  });

  test('validates destination.url unless resolveRequest is configured, persists uploading before dispatch, cleans workingUri on terminal transitions, and supports retry()', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const deletedWorkingFiles: string[] = [];
    const stager: FileStagerAdapter = {
      stageSourceFile: vi.fn(async (_pipelineId, jobId) => ({
        workingUri: `file:///app-data/staged/${jobId}.jpg`,
        sizeBytes: 1_024,
      })),
      deleteWorkingFile: vi.fn(async (uri: string) => {
        deletedWorkingFiles.push(uri);
      }),
    };

    // Spy on transport.upload to assert job is already persisted as 'uploading' before dispatch
    let statusAtUploadDispatch: string | undefined;
    const origUpload = transport.upload.bind(transport);
    transport.upload = async (ctx) => {
      const persisted = await storage.getJob(ctx.pipelineId, ctx.job.id);
      statusAtUploadDispatch = persisted?.status;
      return origUpload(ctx);
    };

    // First attempt fails permanently (400), then manual retry() succeeds
    transport.setScenarioForJob('job-lifecycle', {
      type: 'http_error',
      httpStatus: 400,
      delayMs: 10,
    });
    transport.setScenarioForJob('job-lifecycle', {
      type: 'succeed',
      httpStatus: 200,
      progressSteps: [1],
      stepDelayMs: 10,
    });

    const pipeline = createCorePipeline({
      storage,
      transport,
      stager,
      stagingMode: 'always',
      clock,
    });
    await pipeline.initialize();

    // Missing destination.url without resolveRequest must throw INVALID_SOURCE before DB insert
    await expect(
      pipeline.enqueue({
        source: {
          uri: 'file:///photos/no-url.jpg',
          fileName: 'no-url.jpg',
          mimeType: 'image/jpeg',
        },
        destination: {},
      }),
    ).rejects.toMatchObject({ code: 'INVALID_SOURCE' });

    const job = await pipeline.enqueue({
      id: 'job-lifecycle',
      source: {
        uri: 'file:///photos/original.jpg',
        fileName: 'original.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });
    expect(job.workingUri).toBe('file:///app-data/staged/job-lifecycle.jpg');

    await flushMicrotasks();
    expect(statusAtUploadDispatch).toBe('uploading');

    // First attempt fails with 400
    clock.advanceBy(20);
    await flushMicrotasks();
    const failedJob = await pipeline.getJob('job-lifecycle');
    expect(failedJob?.status).toBe('failed');
    expect(failedJob?.attemptCount).toBe(1);

    // Explicit retry resets attemptCount and completes on second attempt
    const retried = await pipeline.retry('job-lifecycle');
    expect(retried.status).toBe('queued');
    expect(retried.attemptCount).toBe(0);

    await flushMicrotasks();
    clock.advanceBy(30);
    await flushMicrotasks();

    const completed = await pipeline.getJob('job-lifecycle');
    expect(completed?.status).toBe('completed');
    expect(completed?.workingUri).toBeUndefined();
    expect(deletedWorkingFiles).toEqual(['file:///app-data/staged/job-lifecycle.jpg']);
    expect(deletedWorkingFiles).not.toContain('file:///photos/original.jpg');

    await pipeline.dispose();
  });

  test('cancel() aborts an in-flight processor AbortSignal immediately', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });

    let processorStarted!: () => void;
    const processorStartedPromise = new Promise<void>((resolve) => {
      processorStarted = resolve;
    });

    let signalAborted = false;
    const hangingProcessor = {
      name: 'hanging-processor',
      process: vi.fn(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise<{ workingUri: string }>((_resolve, reject) => {
            processorStarted();
            if (signal.aborted) {
              signalAborted = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
              return;
            }
            signal.addEventListener('abort', () => {
              signalAborted = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ),
    };

    const pipeline = createCorePipeline({
      storage,
      transport,
      processors: [hangingProcessor],
      clock,
    });
    await pipeline.initialize();

    const cancelledEvents: string[] = [];
    pipeline.on('cancelled', (e) => cancelledEvents.push(e.job.id));

    await pipeline.enqueue({
      id: 'job-proc-cancel',
      source: {
        uri: 'file:///photos/raw.jpg',
        fileName: 'raw.jpg',
        mimeType: 'image/jpeg',
      },
      destination: { url: 'https://upload.example.com/media' },
    });

    await processorStartedPromise;
    expect((await pipeline.getJob('job-proc-cancel'))?.status).toBe('preparing');

    // cancel() must abort the processor's AbortSignal immediately instead of deadlocking on runExclusive
    await pipeline.cancel('job-proc-cancel');

    expect(signalAborted).toBe(true);
    expect((await pipeline.getJob('job-proc-cancel'))?.status).toBe('cancelled');
    expect(cancelledEvents).toEqual(['job-proc-cancel']);
    expect(transport.getRecordedUploads()).toHaveLength(0);

    await pipeline.dispose();
  });
});
