import type {
  MediaJob,
  MediaPipeline,
  PipelineEventName,
  PipelineEvents,
} from '@rn-media-pipeline/core';
import { describe, expect, it, vi } from 'vitest';
import { createPipelineQueueStore } from '../hooks';

function createMockJob(overrides: Partial<MediaJob> = {}): MediaJob {
  return {
    id: 'job-1',
    pipelineId: 'uploads',
    status: 'queued',
    priority: 0,
    source: {
      uri: 'file:///tmp/photo.jpg',
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
    },
    destination: {
      url: 'https://api.example.com/uploads',
      method: 'POST',
    },
    attemptCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function createMockPipeline(initialJobs: MediaJob[] = []) {
  const listeners = new Map<PipelineEventName, Set<(payload: unknown) => void>>();

  const emit = <K extends PipelineEventName>(event: K, payload: PipelineEvents[K]) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      fn(payload);
    }
  };

  const pipeline = {
    pipelineId: 'uploads',
    listJobs: vi.fn(async () => initialJobs),
    enqueue: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    getJob: vi.fn(),
    initialize: vi.fn(),
    dispose: vi.fn(),
    reconcile: vi.fn(),
    getCapabilities: vi.fn(),
    on: vi.fn(<K extends PipelineEventName>(event: K, fn: (payload: PipelineEvents[K]) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn as (payload: unknown) => void);
      return () => {
        set?.delete(fn as (payload: unknown) => void);
      };
    }),
  } as unknown as MediaPipeline;

  return { pipeline, emit };
}

describe('createPipelineQueueStore', () => {
  it('loads initial jobs on refresh and notifies subscribers', async () => {
    const job1 = createMockJob({ id: 'job-1', status: 'uploading' });
    const { pipeline } = createMockPipeline([job1]);

    const store = createPipelineQueueStore(pipeline);
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);

    expect(store.getSnapshot().isLoading).toBe(true);
    await store.refresh();

    expect(store.getSnapshot().isLoading).toBe(false);
    expect(store.getSnapshot().jobs).toHaveLength(1);
    expect(store.getSnapshot().jobs[0]?.id).toBe('job-1');
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.dispose();
  });

  it('tracks enqueued, progress, status_changed, and completed events live', async () => {
    const { pipeline, emit } = createMockPipeline([]);
    const store = createPipelineQueueStore(pipeline);
    await store.refresh();

    const job = createMockJob({ id: 'job-2', status: 'queued', preparedSizeBytes: 2048 });
    emit('enqueued', { pipelineId: 'uploads', job });
    expect(store.getSnapshot().jobs.map((j) => j.id)).toEqual(['job-2']);

    emit('progress', {
      pipelineId: 'uploads',
      jobId: 'job-2',
      bytesSent: 1024,
      totalBytes: 2048,
      fraction: 0.5,
    });
    expect(store.getSnapshot().progressByJobId['job-2']).toEqual({
      bytesSent: 1024,
      totalBytes: 2048,
      fraction: 0.5,
    });

    const completedJob = { ...job, status: 'completed' as const };
    emit('completed', { pipelineId: 'uploads', job: completedJob, httpStatus: 200 });
    expect(store.getSnapshot().jobs[0]?.status).toBe('completed');
    expect(store.getSnapshot().progressByJobId['job-2']?.fraction).toBe(1);

    store.dispose();
  });

  it('respects status filters and removes jobs when they leave the filtered set', async () => {
    const { pipeline, emit } = createMockPipeline([]);
    const store = createPipelineQueueStore(pipeline, { statuses: ['queued', 'uploading'] });
    await store.refresh();

    const job = createMockJob({ id: 'job-3', status: 'uploading' });
    emit('enqueued', { pipelineId: 'uploads', job });
    expect(store.getSnapshot().jobs).toHaveLength(1);

    emit('completed', {
      pipelineId: 'uploads',
      job: { ...job, status: 'completed' },
      httpStatus: 200,
    });
    expect(store.getSnapshot().jobs).toHaveLength(0);

    store.dispose();
  });

  it('captures refresh errors and stops listening after dispose()', async () => {
    const boom = new Error('sqlite unavailable');
    const { pipeline, emit } = createMockPipeline([]);
    vi.mocked(pipeline.listJobs).mockRejectedValueOnce(boom);

    const store = createPipelineQueueStore(pipeline);
    await store.refresh();

    expect(store.getSnapshot().isLoading).toBe(false);
    expect(store.getSnapshot().error).toBe(boom);

    const listener = vi.fn();
    store.subscribe(listener);
    store.dispose();

    emit('enqueued', { pipelineId: 'uploads', job: createMockJob({ id: 'job-4' }) });
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot().jobs).toHaveLength(0);
  });
});
