import type {
  MediaJob,
  TransportProgressEvent,
  TransportStateChangeEvent,
} from '@rn-media-pipeline/core';
import { describe, expect, test } from 'vitest';
import { FakeClock, FaultInjectionTransport, MemoryStorageAdapter } from '../index';

function makeJob(overrides: Partial<MediaJob> & { id: string }): MediaJob {
  return {
    pipelineId: 'p1',
    status: 'queued',
    priority: 0,
    source: {
      uri: `file:///tmp/${overrides.id}.mp4`,
      fileName: `${overrides.id}.mp4`,
      mimeType: 'video/mp4',
      sizeBytes: 1_000,
    },
    destination: {
      url: 'https://upload.example.com/media',
    },
    attemptCount: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('@rn-media-pipeline/testing fakes', () => {
  test('FakeClock fires timers in chronological order and supports cancellation', () => {
    const clock = new FakeClock(1_000);
    const order: string[] = [];

    clock.setTimeout(() => order.push(`b@${clock.now()}`), 200);
    const cancelled = clock.setTimeout(() => order.push('cancelled'), 150);
    clock.setTimeout(() => order.push(`a@${clock.now()}`), 100);

    clock.clearTimeout(cancelled);
    clock.advanceBy(250);

    expect(order).toEqual(['a@1100', 'b@1200']);
    expect(clock.now()).toBe(1_250);
    expect(clock.pendingTimerCount).toBe(0);
  });

  test('MemoryStorageAdapter enforces composite (pipelineId, id) PK, insertJobIfAbsent, and pipelineId scoping', async () => {
    const storage = new MemoryStorageAdapter();
    await storage.initialize('p1');
    await storage.initialize('p2');

    const jobA = makeJob({ id: 'same-id', pipelineId: 'p1', createdAt: 100 });
    const first = await storage.insertJobIfAbsent('p1', jobA);
    expect(first.inserted).toBe(true);

    // Duplicate in same pipeline returns existing job with inserted: false
    const dup = await storage.insertJobIfAbsent('p1', { ...jobA, priority: 99 });
    expect(dup.inserted).toBe(false);
    expect(dup.job.priority).toBe(0);

    // Same job id in different pipeline succeeds independently
    const otherPipeline = await storage.insertJobIfAbsent(
      'p2',
      makeJob({ id: 'same-id', pipelineId: 'p2', priority: 5 }),
    );
    expect(otherPipeline.inserted).toBe(true);
    expect(otherPipeline.job.pipelineId).toBe('p2');

    expect((await storage.listJobs('p1')).map((j) => j.pipelineId)).toEqual(['p1']);
    expect((await storage.listJobs('p2')).map((j) => j.pipelineId)).toEqual(['p2']);

    // Nullable fields clear cleanly on updateJobStatus
    await storage.updateJobStatus('p1', {
      id: 'same-id',
      status: 'retry_wait',
      nextAttemptAt: 5_000,
      lastErrorCode: 'NETWORK_TIMEOUT',
      lastErrorMessageSafe: 'Timed out',
      updatedAt: 200,
    });
    const cleared = await storage.updateJobStatus('p1', {
      id: 'same-id',
      status: 'completed',
      nextAttemptAt: null,
      lastErrorCode: null,
      lastErrorMessageSafe: null,
      updatedAt: 300,
    });
    expect(cleared?.nextAttemptAt).toBeUndefined();
    expect(cleared?.lastErrorCode).toBeUndefined();
    expect(cleared?.lastErrorMessageSafe).toBeUndefined();

    // Prune respects TTL and maxCompletedJobs
    await storage.insertJobIfAbsent(
      'p1',
      makeJob({ id: 'c2', status: 'completed', updatedAt: 400 }),
    );
    await storage.insertJobIfAbsent(
      'p1',
      makeJob({ id: 'c3', status: 'completed', updatedAt: 500 }),
    );
    const pruned = await storage.prune('p1', { completedTtlMs: 1_000, maxCompletedJobs: 1 }, 600);
    expect(pruned).toBe(2);
    expect((await storage.listJobs('p1')).map((j) => j.id)).toEqual(['c3']);
  });

  test('FaultInjectionTransport simulates progress, 429, 500, timeout, cancel, and delayed duplicate events', async () => {
    const clock = new FakeClock(0);
    const transport = new FaultInjectionTransport({ clock });
    const progressEvents: TransportProgressEvent[] = [];
    const stateEvents: TransportStateChangeEvent[] = [];

    transport.onProgress((e) => progressEvents.push(e));
    transport.onStateChange((e) => stateEvents.push(e));

    // 1. 429 with Retry-After
    transport.enqueueScenario({
      type: 'http_error',
      httpStatus: 429,
      retryAfter: '30',
      delayMs: 20,
    });
    // 2. 500 error
    transport.enqueueScenario({ type: 'http_error', httpStatus: 500, delayMs: 20 });
    // 3. Timeout
    transport.enqueueScenario({ type: 'timeout', delayMs: 20 });
    // 4. Hang + cancel
    transport.enqueueScenario({ type: 'hang', progressSteps: [0.25], stepDelayMs: 10 });
    // 5. Delayed duplicate completion
    transport.enqueueScenario({
      type: 'delayed_duplicate',
      firstDelayMs: 10,
      duplicateDelayMs: 50,
    });

    const job = makeJob({ id: 'j1' });
    const baseCtx = {
      pipelineId: 'p1',
      job,
      fileUri: job.source.uri,
      request: { url: 'https://upload.example.com/media' },
      uploadType: 'binary' as const,
      captureResponse: false,
    };

    await transport.upload(baseCtx);
    await transport.upload(baseCtx);
    await transport.upload(baseCtx);
    const hangTask = await transport.upload(baseCtx);
    await transport.upload(baseCtx);

    clock.advanceBy(15);
    expect(progressEvents).toHaveLength(1);
    expect(progressEvents[0]?.bytesSent).toBe(250);

    await transport.cancel('p1', hangTask.nativeTaskId);
    clock.advanceBy(100);

    expect(
      stateEvents.some(
        (e) =>
          e.httpStatus === 429 &&
          e.errorCode === 'RATE_LIMITED' &&
          e.responseHeaders?.['retry-after'] === '30',
      ),
    ).toBe(true);
    expect(stateEvents.some((e) => e.httpStatus === 500 && e.errorCode === 'HTTP_ERROR')).toBe(
      true,
    );
    expect(stateEvents.some((e) => e.errorCode === 'NETWORK_TIMEOUT')).toBe(true);
    expect(
      stateEvents.some((e) => e.nativeTaskId === hangTask.nativeTaskId && e.status === 'cancelled'),
    ).toBe(true);
    expect(stateEvents.filter((e) => e.status === 'completed')).toHaveLength(2);
  });
});
