import { type Clock, systemClock } from './adapters';
import type { MediaJob } from './types';

export const DEFAULT_MAX_CONCURRENCY = 3;

export type SchedulableJob = Pick<MediaJob, 'id' | 'priority' | 'createdAt' | 'nextAttemptAt'>;

export interface JobSchedulerOptions {
  maxConcurrency?: number;
  clock?: Clock;
  onDispatch?: (job: MediaJob) => void;
}

interface PendingEntry {
  job: MediaJob;
  onDispatch?: (job: MediaJob) => void;
}

interface DelayedEntry {
  job: MediaJob;
  onDispatch?: (job: MediaJob) => void;
  timerHandle: unknown;
}

/**
 * Deterministic comparator: higher priority first, then earlier `createdAt` (FIFO),
 * with `id` ascending as a final tie-breaker.
 */
export function compareJobsForScheduling(a: SchedulableJob, b: SchedulableJob): number {
  if (a.priority !== b.priority) {
    return b.priority - a.priority;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Coordinates concurrency slots, priority + FIFO ordering, and delayed `retry_wait`
 * timers using an injectable `Clock`.
 */
export class JobScheduler {
  private readonly maxConcurrency: number;
  private readonly clock: Clock;
  private readonly defaultOnDispatch: ((job: MediaJob) => void) | undefined;

  private readonly activeJobs = new Set<string>();
  private readonly readyQueue: PendingEntry[] = [];
  private readonly delayedTimers = new Map<string, DelayedEntry>();
  private disposed = false;

  constructor(options?: JobSchedulerOptions) {
    const rawLimit = options?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
    if (!Number.isFinite(rawLimit) || rawLimit < 1) {
      throw new RangeError(`maxConcurrency must be a finite number >= 1, received ${rawLimit}`);
    }
    this.maxConcurrency = Math.floor(rawLimit);
    this.clock = options?.clock ?? systemClock;
    this.defaultOnDispatch = options?.onDispatch;
  }

  get activeCount(): number {
    return this.activeJobs.size;
  }

  get pendingCount(): number {
    return this.readyQueue.length;
  }

  get delayedCount(): number {
    return this.delayedTimers.size;
  }

  isActive(jobId: string): boolean {
    return this.activeJobs.has(jobId);
  }

  schedule(job: MediaJob, onDispatch?: (job: MediaJob) => void): boolean {
    if (this.disposed) {
      return false;
    }

    if (this.activeJobs.has(job.id)) {
      return false;
    }

    // Replace any existing queued or delayed scheduling for the same job ID
    this.cancelScheduled(job.id);

    const entry: PendingEntry = onDispatch ? { job, onDispatch } : { job };
    const nowMs = this.clock.now();

    if (job.nextAttemptAt !== undefined && job.nextAttemptAt > nowMs) {
      const delayMs = job.nextAttemptAt - nowMs;
      const timerHandle = this.clock.setTimeout(() => {
        const delayed = this.delayedTimers.get(job.id);
        if (!delayed) {
          return;
        }
        this.delayedTimers.delete(job.id);
        if (this.disposed || this.activeJobs.has(job.id)) {
          return;
        }
        const pending: PendingEntry = delayed.onDispatch
          ? { job: delayed.job, onDispatch: delayed.onDispatch }
          : { job: delayed.job };
        this.enqueueReady(pending);
        this.drain();
      }, delayMs);

      const delayedEntry: DelayedEntry = onDispatch
        ? { job, onDispatch, timerHandle }
        : { job, timerHandle };
      this.delayedTimers.set(job.id, delayedEntry);
      return true;
    }

    this.enqueueReady(entry);
    this.drain();
    return true;
  }

  releaseSlot(jobId: string): boolean {
    const removed = this.activeJobs.delete(jobId);
    if (!this.disposed) {
      this.drain();
    }
    return removed;
  }

  cancelScheduled(jobId: string): boolean {
    let cancelled = false;

    const delayed = this.delayedTimers.get(jobId);
    if (delayed) {
      this.clock.clearTimeout(delayed.timerHandle);
      this.delayedTimers.delete(jobId);
      cancelled = true;
    }

    const readyIndex = this.readyQueue.findIndex((entry) => entry.job.id === jobId);
    if (readyIndex !== -1) {
      this.readyQueue.splice(readyIndex, 1);
      cancelled = true;
    }

    return cancelled;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (const delayed of this.delayedTimers.values()) {
      this.clock.clearTimeout(delayed.timerHandle);
    }
    this.delayedTimers.clear();
    this.readyQueue.length = 0;
    this.activeJobs.clear();
  }

  private enqueueReady(entry: PendingEntry): void {
    this.readyQueue.push(entry);
    this.readyQueue.sort((a, b) => compareJobsForScheduling(a.job, b.job));
  }

  private drain(): void {
    while (
      !this.disposed &&
      this.activeJobs.size < this.maxConcurrency &&
      this.readyQueue.length > 0
    ) {
      const next = this.readyQueue.shift();
      if (!next) {
        break;
      }
      if (this.activeJobs.has(next.job.id)) {
        continue;
      }
      this.activeJobs.add(next.job.id);
      const dispatch = next.onDispatch ?? this.defaultOnDispatch;
      try {
        dispatch?.(next.job);
      } catch (err) {
        this.activeJobs.delete(next.job.id);
        throw err;
      }
    }
  }
}
