import {
  FakeClock,
  FaultInjectionTransport,
  MemoryStorageAdapter,
} from '@rn-media-pipeline/testing';
import { describe, expect, it } from 'vitest';
import type { FileStagerAdapter, ProcessorAdapter, StorageAdapter } from '../adapters';
import { createCorePipeline } from '../pipeline';
import { JobScheduler } from '../scheduler';
import type { MediaJob, PipelineEvents } from '../types';

function makeJob(id: string): MediaJob {
  return {
    id,
    pipelineId: 'default',
    status: 'queued',
    priority: 0,
    source: { uri: `file:///tmp/${id}.jpg`, fileName: `${id}.jpg`, mimeType: 'image/jpeg' },
    destination: { url: 'https://upload.example.com/files', method: 'POST' },
    attemptCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('v0.2 Alpha core hardening', () => {
  it('limits concurrent processor executions to prepareConcurrency (default 2) independently of upload concurrency', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport();

    let activePrepares = 0;
    let maxConcurrentPrepares = 0;
    const resolvers: Array<() => void> = [];

    const slowProcessor: ProcessorAdapter = {
      name: 'slow-image',
      async process(ctx) {
        activePrepares += 1;
        maxConcurrentPrepares = Math.max(maxConcurrentPrepares, activePrepares);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        activePrepares -= 1;
        return {
          workingUri: `file:///app/staged/${ctx.job.id}-processed.jpg`,
          sizeBytes: 1024,
          metadataModified: true,
        };
      },
    };

    const pipeline = createCorePipeline({
      storage,
      transport,
      clock,
      concurrency: 5,
      prepareConcurrency: 2,
      processors: [slowProcessor],
    });

    await pipeline.initialize();

    await Promise.all([
      pipeline.enqueue({
        id: 'j1',
        source: { uri: 'file:///docs/1.jpg', fileName: '1.jpg', mimeType: 'image/jpeg' },
        destination: { url: 'https://upload.example.com' },
      }),
      pipeline.enqueue({
        id: 'j2',
        source: { uri: 'file:///docs/2.jpg', fileName: '2.jpg', mimeType: 'image/jpeg' },
        destination: { url: 'https://upload.example.com' },
      }),
      pipeline.enqueue({
        id: 'j3',
        source: { uri: 'file:///docs/3.jpg', fileName: '3.jpg', mimeType: 'image/jpeg' },
        destination: { url: 'https://upload.example.com' },
      }),
      pipeline.enqueue({
        id: 'j4',
        source: { uri: 'file:///docs/4.jpg', fileName: '4.jpg', mimeType: 'image/jpeg' },
        destination: { url: 'https://upload.example.com' },
      }),
    ]);

    // Give microtasks time to enter processor.process()
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(maxConcurrentPrepares).toBe(2);
    expect(activePrepares).toBe(2);

    // Release all processors cleanly
    while (resolvers.length > 0 || activePrepares > 0) {
      const r = resolvers.shift();
      r?.();
      await new Promise((res) => setTimeout(res, 5));
    }

    await pipeline.dispose();
  });

  it('re-runs preparing from source.uri on retry_wait when workingUri no longer exists', async () => {
    const clock = new FakeClock(1_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport();
    const existingFiles = new Set<string>(['file:///docs/photo.jpg']);

    const stager: FileStagerAdapter = {
      async stageSourceFile(_pipelineId, jobId, _sourceUri) {
        const uri = `file:///app/staged/${jobId}.jpg`;
        existingFiles.add(uri);
        return { workingUri: uri, sizeBytes: 2048 };
      },
      async deleteWorkingFile(workingUri) {
        existingFiles.delete(workingUri);
      },
      async fileExists(uri) {
        return existingFiles.has(uri);
      },
    };

    const processorInputs: string[] = [];
    const processor: ProcessorAdapter = {
      name: 'mock-image',
      async process(ctx) {
        processorInputs.push(ctx.inputUri);
        const outUri = `file:///app/staged/${ctx.job.id}-processed-${processorInputs.length}.jpg`;
        existingFiles.add(outUri);
        return { workingUri: outUri, sizeBytes: 512, metadataModified: true };
      },
    };

    // Attempt 1 fails with 500 (retryable), attempt 2 succeeds
    transport.setScenarioForJob('job-reprepare', { type: 'http_error', httpStatus: 500 });
    transport.setScenarioForJob('job-reprepare', { type: 'succeed', httpStatus: 200 });

    const pipeline = createCorePipeline({
      storage,
      transport,
      stager,
      clock,
      rng: () => 0.5,
      processors: [processor],
      retry: { maxAttempts: 3, initialDelayMs: 500, maxDelayMs: 5_000, backoff: 'fixed' },
    });

    const completedPromise = new Promise<PipelineEvents['completed']>((resolve) => {
      pipeline.on('completed', resolve);
    });

    await pipeline.initialize();
    await pipeline.enqueue({
      id: 'job-reprepare',
      source: { uri: 'file:///docs/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg' },
      destination: { url: 'https://upload.example.com' },
      stagingMode: 'never',
    });

    // Wait until attempt 1 fails and enters retry_wait
    await new Promise((res) => setTimeout(res, 20));
    const afterFail = await pipeline.getJob('job-reprepare');
    expect(afterFail?.status).toBe('retry_wait');
    expect(processorInputs).toEqual(['file:///docs/photo.jpg']);

    // Simulate OS wiping the processed working file while waiting to retry
    if (afterFail?.workingUri) {
      existingFiles.delete(afterFail.workingUri);
    }

    // Advance clock to fire retry_wait timer
    clock.advanceBy(1_000);
    await completedPromise;

    // Processor must have re-run using source.uri (not the vanished workingUri!)
    expect(processorInputs).toEqual(['file:///docs/photo.jpg', 'file:///docs/photo.jpg']);

    await pipeline.dispose();
  });

  it('forwards storage.onStorageRecovered events to pipeline.on("storage_recovered")', async () => {
    const baseStorage = new MemoryStorageAdapter();
    let recoveredListener:
      | ((event: { pipelineId: string; reason: string; backupPath?: string }) => void)
      | undefined;

    const storageWithRecovery: StorageAdapter = {
      initialize: (p, c) => baseStorage.initialize(p, c),
      insertJobIfAbsent: (p, j) => baseStorage.insertJobIfAbsent(p, j),
      updateJobStatus: (p, u) => baseStorage.updateJobStatus(p, u),
      getJob: (p, id) => baseStorage.getJob(p, id),
      listJobs: (p, f) => baseStorage.listJobs(p, f),
      deleteJobs: (p, ids) => baseStorage.deleteJobs(p, ids),
      upsertTransfer: (p, t) => baseStorage.upsertTransfer(p, t),
      getLatestTransferForJob: (p, j) => baseStorage.getLatestTransferForJob(p, j),
      listTransfersForPipeline: (p) => baseStorage.listTransfersForPipeline(p),
      recordAttempt: (p, a) => baseStorage.recordAttempt(p, a),
      listAttemptsForJob: (p, j) => baseStorage.listAttemptsForJob(p, j),
      prune: (p, r, n) => baseStorage.prune(p, r, n),
      onStorageRecovered(_pipelineId, listener) {
        recoveredListener = listener;
        return () => {
          recoveredListener = undefined;
        };
      },
    };

    const transport = new FaultInjectionTransport();
    const pipeline = createCorePipeline({
      pipelineId: 'alpha',
      storage: storageWithRecovery,
      transport,
    });

    const received: Array<PipelineEvents['storage_recovered']> = [];
    pipeline.on('storage_recovered', (ev) => received.push(ev));

    await pipeline.initialize();
    recoveredListener?.({
      pipelineId: 'alpha',
      reason: 'PRAGMA quick_check failed',
      backupPath: '/tmp/db.corrupt.123',
    });

    expect(received).toEqual([
      {
        pipelineId: 'alpha',
        reason: 'PRAGMA quick_check failed',
        backupPath: '/tmp/db.corrupt.123',
      },
    ]);

    await pipeline.dispose();
    expect(recoveredListener).toBeUndefined();
  });

  it('JobScheduler.drain() releases concurrency slot if onDispatch throws synchronously', () => {
    const scheduler = new JobScheduler({ maxConcurrency: 1 });
    const job1 = makeJob('j1');
    const job2 = makeJob('j2');

    expect(() =>
      scheduler.schedule(job1, () => {
        throw new Error('sync boom');
      }),
    ).toThrow('sync boom');

    expect(scheduler.activeCount).toBe(0);
    expect(scheduler.isActive('j1')).toBe(false);

    const dispatched: string[] = [];
    scheduler.schedule(job2, (j) => dispatched.push(j.id));
    expect(dispatched).toEqual(['j2']);
    expect(scheduler.activeCount).toBe(1);
  });
});
