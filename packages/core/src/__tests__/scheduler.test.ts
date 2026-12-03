import { FakeClock } from '@rn-media-pipeline/testing';
import { describe, expect, test, vi } from 'vitest';
import { PipelineEventBus } from '../event-bus';
import { JobScheduler } from '../scheduler';
import type { MediaJob } from '../types';
import { DEFAULT_PIPELINE_ID } from '../types';

function makeJob(overrides: Partial<MediaJob> & { id: string }): MediaJob {
  return {
    pipelineId: DEFAULT_PIPELINE_ID,
    status: 'queued',
    priority: 0,
    source: {
      uri: `file:///tmp/${overrides.id}.jpg`,
      fileName: `${overrides.id}.jpg`,
      mimeType: 'image/jpeg',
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

describe('scheduler & event bus', () => {
  test('orders queued jobs by priority descending then createdAt ascending (FIFO)', () => {
    const clock = new FakeClock(1_000);
    const dispatched: string[] = [];
    const scheduler = new JobScheduler({
      maxConcurrency: 1,
      clock,
      onDispatch: (job) => {
        dispatched.push(job.id);
      },
    });

    // Occupy the single slot first so subsequent jobs queue up
    scheduler.schedule(makeJob({ id: 'running', priority: 0, createdAt: 100 }));
    expect(dispatched).toEqual(['running']);

    // Queue out-of-order jobs with varying priorities and timestamps
    scheduler.schedule(makeJob({ id: 'low-early', priority: 1, createdAt: 200 }));
    scheduler.schedule(makeJob({ id: 'high-late', priority: 10, createdAt: 500 }));
    scheduler.schedule(makeJob({ id: 'high-early', priority: 10, createdAt: 300 }));
    scheduler.schedule(makeJob({ id: 'mid-earliest', priority: 5, createdAt: 150 }));
    scheduler.schedule(makeJob({ id: 'low-late', priority: 1, createdAt: 400 }));

    scheduler.releaseSlot('running');
    scheduler.releaseSlot('high-early');
    scheduler.releaseSlot('high-late');
    scheduler.releaseSlot('mid-earliest');
    scheduler.releaseSlot('low-early');
    scheduler.releaseSlot('low-late');

    expect(dispatched).toEqual([
      'running',
      'high-early',
      'high-late',
      'mid-earliest',
      'low-early',
      'low-late',
    ]);
    expect(scheduler.activeCount).toBe(0);
  });

  test('never exceeds configured concurrency limit (default 3)', () => {
    const clock = new FakeClock(1_000);
    const dispatched: string[] = [];
    let maxObservedConcurrency = 0;

    const scheduler = new JobScheduler({
      clock,
      onDispatch: (job) => {
        dispatched.push(job.id);
        maxObservedConcurrency = Math.max(maxObservedConcurrency, scheduler.activeCount);
      },
    });

    for (let i = 1; i <= 8; i += 1) {
      scheduler.schedule(makeJob({ id: `job-${i}`, priority: 0, createdAt: 1_000 + i }));
    }

    expect(scheduler.activeCount).toBe(3);
    expect(dispatched).toEqual(['job-1', 'job-2', 'job-3']);

    // Release slots one by one until all jobs finish
    while (dispatched.length < 8 || scheduler.activeCount > 0) {
      const nextToRelease = dispatched.find((id) => scheduler.isActive(id));
      if (!nextToRelease) {
        break;
      }
      scheduler.releaseSlot(nextToRelease);
      expect(scheduler.activeCount).toBeLessThanOrEqual(3);
    }

    expect(maxObservedConcurrency).toBe(3);
    expect(dispatched).toHaveLength(8);
    expect(scheduler.activeCount).toBe(0);
  });

  test('schedules retry_wait jobs using FakeClock and cancels timers on cancel/dispose', () => {
    const clock = new FakeClock(10_000);
    const dispatched: string[] = [];

    const scheduler = new JobScheduler({
      maxConcurrency: 3,
      clock,
      onDispatch: (job) => {
        dispatched.push(job.id);
      },
    });

    scheduler.schedule(
      makeJob({
        id: 'retry-1',
        status: 'retry_wait',
        nextAttemptAt: 15_000,
      }),
    );
    scheduler.schedule(
      makeJob({
        id: 'retry-2',
        status: 'retry_wait',
        nextAttemptAt: 20_000,
      }),
    );
    scheduler.schedule(
      makeJob({
        id: 'retry-3',
        status: 'retry_wait',
        nextAttemptAt: 25_000,
      }),
    );

    expect(dispatched).toEqual([]);
    expect(clock.pendingTimerCount).toBe(3);

    // Cancel retry-2 before its timer fires
    expect(scheduler.cancelScheduled('retry-2')).toBe(true);
    expect(scheduler.cancelScheduled('retry-2')).toBe(false);
    expect(clock.pendingTimerCount).toBe(2);

    // Advance to 15_000 -> retry-1 dispatches
    clock.advanceBy(5_000);
    expect(dispatched).toEqual(['retry-1']);

    // Advance to 20_000 -> cancelled retry-2 does NOT dispatch
    clock.advanceBy(5_000);
    expect(dispatched).toEqual(['retry-1']);

    // Dispose cancels remaining pending timer (retry-3)
    scheduler.dispose();
    expect(clock.pendingTimerCount).toBe(0);

    clock.advanceBy(10_000);
    expect(dispatched).toEqual(['retry-1']);
  });

  test('event bus isolates listener exceptions and supports idempotent unsubscribe', () => {
    const onListenerError = vi.fn();
    const bus = new PipelineEventBus({ onListenerError });

    const calls: string[] = [];
    const job = makeJob({ id: 'job-bus' });

    bus.on('enqueued', () => {
      calls.push('throwing');
      throw new Error('listener boom');
    });

    const unsubSecond = bus.on('enqueued', (payload) => {
      calls.push(`second:${payload.job.id}`);
    });

    bus.on('enqueued', (payload) => {
      calls.push(`third:${payload.job.id}`);
    });

    expect(() => bus.emit('enqueued', { pipelineId: DEFAULT_PIPELINE_ID, job })).not.toThrow();
    expect(calls).toEqual(['throwing', 'second:job-bus', 'third:job-bus']);
    expect(onListenerError).toHaveBeenCalledTimes(1);

    // Idempotent unsubscribe
    unsubSecond();
    unsubSecond();

    calls.length = 0;
    bus.emit('enqueued', { pipelineId: DEFAULT_PIPELINE_ID, job });
    expect(calls).toEqual(['throwing', 'third:job-bus']);

    // clear() removes all listeners
    bus.clear();
    calls.length = 0;
    bus.emit('enqueued', { pipelineId: DEFAULT_PIPELINE_ID, job });
    expect(calls).toEqual([]);
  });
});
