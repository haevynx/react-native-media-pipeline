import type {
  EnqueueJobInput,
  JobStatus,
  ListJobsFilter,
  MediaJob,
  MediaPipeline,
} from '@rn-media-pipeline/core';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

export interface JobProgressInfo {
  bytesSent: number;
  totalBytes: number;
  fraction: number;
}

export interface PipelineQueueSnapshot {
  jobs: readonly MediaJob[];
  progressByJobId: Readonly<Record<string, JobProgressInfo>>;
  isLoading: boolean;
  error: unknown;
}

export interface PipelineQueueStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PipelineQueueSnapshot;
  refresh(): Promise<void>;
  dispose(): void;
}

const ACTIVE_STATUSES: ReadonlySet<JobStatus> = new Set([
  'queued',
  'preparing',
  'ready',
  'uploading',
  'verifying',
  'retry_wait',
]);

function matchesFilter(job: MediaJob, filter?: ListJobsFilter): boolean {
  if (!filter?.statuses || filter.statuses.length === 0) return true;
  return filter.statuses.includes(job.status);
}

function upsertJob(
  jobs: readonly MediaJob[],
  job: MediaJob,
  filter?: ListJobsFilter,
): readonly MediaJob[] {
  const included = matchesFilter(job, filter);
  const existingIdx = jobs.findIndex((item) => item.id === job.id);

  if (!included) {
    if (existingIdx === -1) return jobs;
    return [...jobs.slice(0, existingIdx), ...jobs.slice(existingIdx + 1)];
  }

  let next: MediaJob[];
  if (existingIdx === -1) {
    next = [job, ...jobs];
  } else {
    next = [...jobs];
    next[existingIdx] = job;
  }

  if (filter?.limit !== undefined && next.length > filter.limit) {
    return next.slice(0, filter.limit);
  }
  return next;
}

/**
 * Framework-agnostic reactive store backed by a `MediaPipeline` instance.
 * Compatible with React 18/19 `useSyncExternalStore` and testable in pure Node/Vitest.
 */
export function createPipelineQueueStore(
  pipeline: MediaPipeline,
  filter?: ListJobsFilter,
): PipelineQueueStore {
  let snapshot: PipelineQueueSnapshot = {
    jobs: [],
    progressByJobId: {},
    isLoading: true,
    error: null,
  };
  let disposed = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setSnapshot = (next: PipelineQueueSnapshot) => {
    if (disposed) return;
    snapshot = next;
    emit();
  };

  const unsubscribers = [
    pipeline.on('enqueued', ({ job }) => {
      setSnapshot({
        ...snapshot,
        jobs: upsertJob(snapshot.jobs, job, filter),
      });
    }),
    pipeline.on('status_changed', ({ job }) => {
      setSnapshot({
        ...snapshot,
        jobs: upsertJob(snapshot.jobs, job, filter),
      });
    }),
    pipeline.on('completed', ({ job }) => {
      const total = job.preparedSizeBytes ?? job.source.sizeBytes ?? 0;
      const nextProgress = { ...snapshot.progressByJobId };
      nextProgress[job.id] = {
        bytesSent: total,
        totalBytes: total,
        fraction: 1,
      };
      setSnapshot({
        ...snapshot,
        jobs: upsertJob(snapshot.jobs, job, filter),
        progressByJobId: nextProgress,
      });
    }),
    pipeline.on('failed', ({ job }) => {
      setSnapshot({
        ...snapshot,
        jobs: upsertJob(snapshot.jobs, job, filter),
      });
    }),
    pipeline.on('cancelled', ({ job }) => {
      setSnapshot({
        ...snapshot,
        jobs: upsertJob(snapshot.jobs, job, filter),
      });
    }),
    pipeline.on('progress', ({ jobId, bytesSent, totalBytes, fraction }) => {
      setSnapshot({
        ...snapshot,
        progressByJobId: {
          ...snapshot.progressByJobId,
          [jobId]: { bytesSent, totalBytes, fraction },
        },
      });
    }),
  ];

  const refresh = async (): Promise<void> => {
    try {
      const jobs = await pipeline.listJobs(filter);
      setSnapshot({
        ...snapshot,
        jobs,
        isLoading: false,
        error: null,
      });
    } catch (error) {
      setSnapshot({
        ...snapshot,
        isLoading: false,
        error,
      });
    }
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): PipelineQueueSnapshot {
      return snapshot;
    },
    refresh,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      listeners.clear();
    },
  };
}

export interface UsePipelineQueueResult {
  jobs: readonly MediaJob[];
  progressByJobId: Readonly<Record<string, JobProgressInfo>>;
  activeCount: number;
  isLoading: boolean;
  error: unknown;
  refresh: () => Promise<void>;
  enqueue: (input: EnqueueJobInput) => Promise<MediaJob>;
  cancel: (jobId: string) => Promise<void>;
  retry: (jobId: string) => Promise<MediaJob>;
}

/**
 * React hook that subscribes to a `MediaPipeline` queue and live transfer progress.
 */
export function usePipelineQueue(
  pipeline: MediaPipeline,
  filter?: ListJobsFilter,
): UsePipelineQueueResult {
  const statusKey = filter?.statuses?.join(',') ?? '';
  const limit = filter?.limit;
  const offset = filter?.offset;

  const stableFilter = useMemo<ListJobsFilter | undefined>(() => {
    if (!statusKey && limit === undefined && offset === undefined) return undefined;
    const next: ListJobsFilter = {};
    if (statusKey) {
      next.statuses = statusKey.split(',') as JobStatus[];
    }
    if (limit !== undefined) {
      next.limit = limit;
    }
    if (offset !== undefined) {
      next.offset = offset;
    }
    return next;
  }, [statusKey, limit, offset]);

  const store = useMemo(
    () => createPipelineQueueStore(pipeline, stableFilter),
    [pipeline, stableFilter],
  );

  useEffect(() => {
    void store.refresh();
    return () => {
      store.dispose();
    };
  }, [store]);

  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const activeCount = useMemo(
    () => snapshot.jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length,
    [snapshot.jobs],
  );

  const enqueue = useCallback((input: EnqueueJobInput) => pipeline.enqueue(input), [pipeline]);
  const cancel = useCallback((jobId: string) => pipeline.cancel(jobId), [pipeline]);
  const retry = useCallback((jobId: string) => pipeline.retry(jobId), [pipeline]);

  return {
    jobs: snapshot.jobs,
    progressByJobId: snapshot.progressByJobId,
    activeCount,
    isLoading: snapshot.isLoading,
    error: snapshot.error,
    refresh: store.refresh,
    enqueue,
    cancel,
    retry,
  };
}

export interface UseUploadJobResult {
  job: MediaJob | null;
  progress: JobProgressInfo;
  isUploading: boolean;
  isCompleted: boolean;
  isFailed: boolean;
  isLoading: boolean;
  cancel: () => Promise<void>;
  retry: () => Promise<MediaJob | null>;
}

const ZERO_PROGRESS: JobProgressInfo = { bytesSent: 0, totalBytes: 0, fraction: 0 };

/**
 * React hook that tracks a single upload job's state and live byte progress.
 */
export function useUploadJob(
  pipeline: MediaPipeline,
  jobId: string | null | undefined,
): UseUploadJobResult {
  const { jobs, progressByJobId, isLoading } = usePipelineQueue(pipeline);

  const job = useMemo(
    () => (jobId ? (jobs.find((item) => item.id === jobId) ?? null) : null),
    [jobs, jobId],
  );

  const progress = useMemo<JobProgressInfo>(() => {
    if (!jobId) return ZERO_PROGRESS;
    const live = progressByJobId[jobId];
    if (live) return live;
    if (job?.status === 'completed') {
      const total = job.preparedSizeBytes ?? job.source.sizeBytes ?? 0;
      return { bytesSent: total, totalBytes: total, fraction: 1 };
    }
    return ZERO_PROGRESS;
  }, [jobId, progressByJobId, job]);

  const cancel = useCallback(async () => {
    if (!jobId) return;
    await pipeline.cancel(jobId);
  }, [pipeline, jobId]);

  const retry = useCallback(async () => {
    if (!jobId) return null;
    return pipeline.retry(jobId);
  }, [pipeline, jobId]);

  return {
    job,
    progress,
    isUploading:
      job?.status === 'preparing' || job?.status === 'uploading' || job?.status === 'verifying',
    isCompleted: job?.status === 'completed',
    isFailed: job?.status === 'failed',
    isLoading,
    cancel,
    retry,
  };
}
