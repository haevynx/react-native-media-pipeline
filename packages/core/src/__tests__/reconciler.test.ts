import {
  FakeClock,
  FaultInjectionTransport,
  MemoryStorageAdapter,
} from '@rn-media-pipeline/testing';
import { describe, expect, test, vi } from 'vitest';
import type { FileStagerAdapter } from '../adapters';
import { PipelineEventBus } from '../event-bus';
import { reconcilePipeline } from '../reconciler';
import { DEFAULT_RETRY_POLICY } from '../retry-policy';
import type { MediaJob, MediaTransferRecord } from '../types';
import { DEFAULT_PIPELINE_ID } from '../types';

function makeJob(overrides: Partial<MediaJob> & { id: string }): MediaJob {
  return {
    pipelineId: DEFAULT_PIPELINE_ID,
    status: 'uploading',
    priority: 0,
    source: {
      uri: `file:///photos/${overrides.id}.jpg`,
      fileName: `${overrides.id}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 2_048,
    },
    workingUri: `file:///app-data/staged/${overrides.id}.jpg`,
    destination: {
      url: 'https://upload.example.com/media',
      method: 'POST',
      uploadType: 'binary',
    },
    attemptCount: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

function makeTransfer(
  overrides: Partial<MediaTransferRecord> & { id: string; jobId: string; nativeTaskId: string },
): MediaTransferRecord {
  return {
    pipelineId: DEFAULT_PIPELINE_ID,
    platform: 'memory',
    nativeStatus: 'running',
    bytesSent: 0,
    totalBytes: 2_048,
    createdAt: 1_000,
    updatedAt: 1_500,
    ...overrides,
  };
}

describe('startup reconciliation (Cases A–E)', () => {
  test('Case A: transitions uploading job with completed native transfer to completed (or verifying when verifyResponse configured)', async () => {
    const clock = new FakeClock(5_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();
    const deletedWorkingFiles: string[] = [];
    const stager: FileStagerAdapter = {
      stageSourceFile: vi.fn(),
      deleteWorkingFile: vi.fn(async (uri: string) => {
        deletedWorkingFiles.push(uri);
      }),
    };

    // Subcase A1: without verifyResponse -> transitions directly to completed
    const job1 = makeJob({ id: 'job-a1' });
    await storage.insertJobIfAbsent(DEFAULT_PIPELINE_ID, job1);
    await storage.upsertTransfer(
      DEFAULT_PIPELINE_ID,
      makeTransfer({
        id: 'tx-a1',
        jobId: 'job-a1',
        nativeTaskId: 'task-a1',
        nativeStatus: 'completed',
        bytesSent: 2_048,
        httpStatus: 201,
      }),
    );

    const completedEvents: Array<{ jobId: string; httpStatus?: number }> = [];
    eventBus.on('completed', (payload) => {
      completedEvents.push({
        jobId: payload.job.id,
        ...(payload.httpStatus !== undefined ? { httpStatus: payload.httpStatus } : {}),
      });
    });

    const report1 = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      stager,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
    });

    expect(report1.reconciledCompleted).toBe(1);
    const updated1 = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-a1');
    expect(updated1?.status).toBe('completed');
    expect(updated1?.workingUri).toBeUndefined();
    expect(deletedWorkingFiles).toEqual(['file:///app-data/staged/job-a1.jpg']);
    expect(completedEvents).toEqual([{ jobId: 'job-a1', httpStatus: 201 }]);

    // Subcase A2: with verifyResponse -> transitions uploading -> verifying -> completed
    const job2 = makeJob({ id: 'job-a2' });
    await storage.insertJobIfAbsent(DEFAULT_PIPELINE_ID, job2);
    await storage.upsertTransfer(
      DEFAULT_PIPELINE_ID,
      makeTransfer({
        id: 'tx-a2',
        jobId: 'job-a2',
        nativeTaskId: 'task-a2',
        nativeStatus: 'completed',
        bytesSent: 2_048,
        httpStatus: 200,
        responseHeadersSafe: { etag: '"abc123"' },
        responseBodySafe: '{"ok":true}',
      }),
    );

    const statusTransitions: Array<{ jobId: string; from: string; to: string }> = [];
    eventBus.on('status_changed', (payload) => {
      statusTransitions.push({ jobId: payload.jobId, from: payload.from, to: payload.to });
    });

    const verifyResponse = vi.fn(async (ctx) => {
      expect(ctx.job.status).toBe('verifying');
      expect(ctx.httpStatus).toBe(200);
      expect(ctx.headers).toEqual({ etag: '"abc123"' });
      expect(ctx.body).toBe('{"ok":true}');
    });

    const report2 = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      stager,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
      verifyResponse,
    });

    expect(report2.reconciledCompleted).toBe(1);
    expect(verifyResponse).toHaveBeenCalledTimes(1);
    const updated2 = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-a2');
    expect(updated2?.status).toBe('completed');
    expect(statusTransitions).toEqual([
      { jobId: 'job-a2', from: 'uploading', to: 'verifying' },
      { jobId: 'job-a2', from: 'verifying', to: 'completed' },
    ]);
    expect(deletedWorkingFiles).toContain('file:///app-data/staged/job-a2.jpg');
  });

  test('Case B: transitions uploading job with failed native transfer to retry_wait or failed', async () => {
    const clock = new FakeClock(10_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();

    // Retryable 503 error with attempts remaining -> retry_wait
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-b-retry', attemptCount: 1 }),
    );
    await storage.upsertTransfer(
      DEFAULT_PIPELINE_ID,
      makeTransfer({
        id: 'tx-b-retry',
        jobId: 'job-b-retry',
        nativeTaskId: 'task-b-retry',
        nativeStatus: 'failed',
        httpStatus: 503,
        errorCode: 'HTTP_ERROR',
        errorMessageSafe: 'Service Unavailable',
      }),
    );

    // Non-retryable 400 error -> failed
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-b-perm', attemptCount: 1 }),
    );
    await storage.upsertTransfer(
      DEFAULT_PIPELINE_ID,
      makeTransfer({
        id: 'tx-b-perm',
        jobId: 'job-b-perm',
        nativeTaskId: 'task-b-perm',
        nativeStatus: 'failed',
        httpStatus: 400,
        errorCode: 'HTTP_ERROR',
        errorMessageSafe: 'Bad Request',
      }),
    );

    const retryEvents: string[] = [];
    const failedEvents: string[] = [];
    eventBus.on('retry_scheduled', (e) => retryEvents.push(e.job.id));
    eventBus.on('failed', (e) => failedEvents.push(e.job.id));

    const report = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
      rng: () => 0.5,
    });

    expect(report.reconciledFailed).toBe(2);

    const retryJob = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-b-retry');
    expect(retryJob?.status).toBe('retry_wait');
    expect(retryJob?.nextAttemptAt).toBe(10_500);
    expect(retryJob?.lastErrorCode).toBe('HTTP_ERROR');

    const failedJob = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-b-perm');
    expect(failedJob?.status).toBe('failed');
    expect(failedJob?.nextAttemptAt).toBeUndefined();
    expect(failedJob?.lastErrorCode).toBe('HTTP_ERROR');

    expect(retryEvents).toEqual(['job-b-retry']);
    expect(failedEvents).toEqual(['job-b-perm']);
  });

  test('Case C: re-attaches listener to still-running native transfer without duplicating upload', async () => {
    const clock = new FakeClock(20_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();

    await storage.insertJobIfAbsent(DEFAULT_PIPELINE_ID, makeJob({ id: 'job-c' }));
    transport.seedActiveTransfer({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-c',
      nativeTaskId: 'live-task-c',
      nativeStatus: 'running',
      bytesSent: 1_024,
      totalBytes: 2_048,
    });

    const reattached: Array<{ jobId: string; nativeTaskId: string }> = [];

    const report = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
      onReattach: (job, nativeTaskId) => {
        reattached.push({ jobId: job.id, nativeTaskId });
      },
    });

    expect(report.reattachedRunning).toBe(1);
    expect(reattached).toEqual([{ jobId: 'job-c', nativeTaskId: 'live-task-c' }]);
    expect(transport.getRecordedUploads()).toHaveLength(0);
    expect(transport.getCancelledTaskIds()).toHaveLength(0);

    const job = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-c');
    expect(job?.status).toBe('uploading');
  });

  test('Case D: marks uploading/preparing job with missing native task as NATIVE_TASK_NOT_FOUND and schedules retry', async () => {
    const clock = new FakeClock(30_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();

    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-d-uploading', status: 'uploading', attemptCount: 1, createdAt: 1_000 }),
    );
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-d-preparing', status: 'preparing', attemptCount: 0, createdAt: 2_000 }),
    );

    const retryEvents: Array<{ jobId: string; code: string }> = [];
    eventBus.on('retry_scheduled', (e) => {
      retryEvents.push({ jobId: e.job.id, code: e.error.code });
    });

    const report = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
      rng: () => 0.5,
    });

    expect(report.recoveredStale).toBe(2);

    const uploadingJob = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-d-uploading');
    expect(uploadingJob?.status).toBe('retry_wait');
    expect(uploadingJob?.lastErrorCode).toBe('NATIVE_TASK_NOT_FOUND');
    expect(uploadingJob?.nextAttemptAt).toBe(30_500);

    const preparingJob = await storage.getJob(DEFAULT_PIPELINE_ID, 'job-d-preparing');
    expect(preparingJob?.status).toBe('retry_wait');
    expect(preparingJob?.lastErrorCode).toBe('NATIVE_TASK_NOT_FOUND');
    expect(preparingJob?.nextAttemptAt).toBe(30_500);

    expect(retryEvents).toEqual([
      { jobId: 'job-d-uploading', code: 'NATIVE_TASK_NOT_FOUND' },
      { jobId: 'job-d-preparing', code: 'NATIVE_TASK_NOT_FOUND' },
    ]);
  });

  test('Case E: cancels orphaned native task for THIS pipelineId only, never touching another pipelineId', async () => {
    const clock = new FakeClock(40_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();

    // Orphan in pipeline-alpha (no local job in storage)
    transport.seedActiveTransfer({
      pipelineId: 'pipeline-alpha',
      jobId: 'ghost-alpha-job',
      nativeTaskId: 'orphan-alpha-task',
      nativeStatus: 'running',
      bytesSent: 100,
      totalBytes: 1_000,
    });

    // Live task in pipeline-beta (different pipelineId — must NEVER be touched)
    transport.seedActiveTransfer({
      pipelineId: 'pipeline-beta',
      jobId: 'beta-job-1',
      nativeTaskId: 'beta-task-1',
      nativeStatus: 'running',
      bytesSent: 200,
      totalBytes: 1_000,
    });

    const report = await reconcilePipeline({
      pipelineId: 'pipeline-alpha',
      storage,
      transport,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
    });

    expect(report.cancelledOrphans).toBe(1);
    expect(transport.getCancelledTaskIds()).toEqual(['orphan-alpha-task']);

    // Verify pipeline-beta's transfer is still running untouched
    const betaTransfers = await transport.getActiveTransfers('pipeline-beta');
    expect(betaTransfers).toHaveLength(1);
    expect(betaTransfers[0]?.nativeTaskId).toBe('beta-task-1');
    expect(betaTransfers[0]?.nativeStatus).toBe('running');
  });

  test('live running transfer takes precedence over stale failed storedTransfer and Case E cancels non-reattached running transfers', async () => {
    const clock = new FakeClock(50_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });
    const eventBus = new PipelineEventBus();

    // Job 1: attempt 1 failed (leaving stale failed storedTransfer), attempt 2 is live running
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-retry-live', status: 'uploading', attemptCount: 2 }),
    );
    await storage.upsertTransfer(
      DEFAULT_PIPELINE_ID,
      makeTransfer({
        id: 'tx-attempt-1',
        jobId: 'job-retry-live',
        nativeTaskId: 'stale-failed-task',
        nativeStatus: 'failed',
        httpStatus: 503,
        errorCode: 'HTTP_ERROR',
        errorMessageSafe: 'Service Unavailable',
      }),
    );
    transport.seedActiveTransfer({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-retry-live',
      nativeTaskId: 'live-attempt-2-task',
      nativeStatus: 'running',
      bytesSent: 512,
      totalBytes: 2_048,
    });

    // Job 2: has a completed terminalSnapshot AND a lingering stale running task for the same jobId
    await storage.insertJobIfAbsent(
      DEFAULT_PIPELINE_ID,
      makeJob({ id: 'job-completed-plus-stale', status: 'uploading', attemptCount: 2 }),
    );
    transport.seedActiveTransfer({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-completed-plus-stale',
      nativeTaskId: 'completed-task-2',
      nativeStatus: 'completed',
      bytesSent: 2_048,
      totalBytes: 2_048,
      httpStatus: 200,
    });
    transport.seedActiveTransfer({
      pipelineId: DEFAULT_PIPELINE_ID,
      jobId: 'job-completed-plus-stale',
      nativeTaskId: 'stale-duplicate-running-task',
      nativeStatus: 'running',
      bytesSent: 128,
      totalBytes: 2_048,
    });

    const reattached: Array<{ jobId: string; nativeTaskId: string }> = [];

    const report = await reconcilePipeline({
      pipelineId: DEFAULT_PIPELINE_ID,
      storage,
      transport,
      eventBus,
      retryPolicy: DEFAULT_RETRY_POLICY,
      clock,
      onReattach: (job, nativeTaskId) => {
        reattached.push({ jobId: job.id, nativeTaskId });
      },
    });

    // Job 1 was reattached (Case C), NOT misclassified as failed (Case B)
    expect(report.reattachedRunning).toBe(1);
    expect(report.reconciledFailed).toBe(0);
    expect(reattached).toEqual([{ jobId: 'job-retry-live', nativeTaskId: 'live-attempt-2-task' }]);
    expect((await storage.getJob(DEFAULT_PIPELINE_ID, 'job-retry-live'))?.status).toBe('uploading');

    // Job 2 transitioned to completed (Case A) and its non-reattached running task was cancelled (Case E)
    expect(report.reconciledCompleted).toBe(1);
    expect(report.cancelledOrphans).toBe(1);
    expect((await storage.getJob(DEFAULT_PIPELINE_ID, 'job-completed-plus-stale'))?.status).toBe(
      'completed',
    );
    expect(transport.getCancelledTaskIds()).toEqual(['stale-duplicate-running-task']);
  });
});
