import {
  type Clock,
  type JobStatus,
  type MediaJob,
  type MediaPipeline,
  type PipelineEventName,
  type PlatformCapabilities,
  redactErrorMessage,
  redactUrl,
  systemClock,
} from '@rn-media-pipeline/core';

export const DEFAULT_MAX_DIAGNOSTIC_EVENTS = 200;

export interface DiagnosticEventRecord {
  timestamp: number;
  event: PipelineEventName;
  jobId?: string;
  summary: string;
}

export interface RedactedJobSummary {
  id: string;
  status: JobStatus;
  attemptCount: number;
  mimeType: string;
  destinationUrlRedacted?: string;
  lastErrorCode?: string;
  lastErrorMessageSafe?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DiagnosticsSnapshot {
  exportedAt: number;
  pipelineId: string;
  capabilities: PlatformCapabilities;
  jobCounts: Partial<Record<JobStatus, number>>;
  jobs: RedactedJobSummary[];
  events: DiagnosticEventRecord[];
}

export interface DiagnosticsCollectorOptions {
  maxEvents?: number;
  clock?: Clock;
}

export interface DiagnosticsCollector {
  getEvents(): DiagnosticEventRecord[];
  exportSnapshot(): Promise<DiagnosticsSnapshot>;
  clear(): void;
  dispose(): void;
}

function sanitizeJob(job: MediaJob): RedactedJobSummary {
  const summary: RedactedJobSummary = {
    id: job.id,
    status: job.status,
    attemptCount: job.attemptCount,
    mimeType: job.source.mimeType,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.destination.url) {
    summary.destinationUrlRedacted = redactUrl(job.destination.url);
  }
  if (job.lastErrorCode) {
    summary.lastErrorCode = job.lastErrorCode;
  }
  if (job.lastErrorMessageSafe) {
    summary.lastErrorMessageSafe = redactErrorMessage(job.lastErrorMessageSafe);
  }
  return summary;
}

export function createDiagnosticsCollector(
  pipeline: MediaPipeline,
  options: DiagnosticsCollectorOptions = {},
): DiagnosticsCollector {
  const maxEvents = Math.max(1, Math.floor(options.maxEvents ?? DEFAULT_MAX_DIAGNOSTIC_EVENTS));
  const clock = options.clock ?? systemClock;
  const events: DiagnosticEventRecord[] = [];
  const unsubscribers: Array<() => void> = [];

  function push(record: DiagnosticEventRecord): void {
    events.push(record);
    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
    }
  }

  unsubscribers.push(
    pipeline.on('enqueued', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'enqueued',
        jobId: ev.job.id,
        summary: 'Job enqueued',
      });
    }),
    pipeline.on('status_changed', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'status_changed',
        jobId: ev.jobId,
        summary: `${ev.from} -> ${ev.to}`,
      });
    }),
    pipeline.on('completed', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'completed',
        jobId: ev.job.id,
        summary: `Completed (HTTP ${ev.httpStatus ?? 'n/a'})`,
      });
    }),
    pipeline.on('failed', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'failed',
        jobId: ev.job.id,
        summary: `${ev.error.code}: ${redactErrorMessage(ev.error.message)}`,
      });
    }),
    pipeline.on('cancelled', (ev) => {
      push({ timestamp: clock.now(), event: 'cancelled', jobId: ev.job.id, summary: 'Cancelled' });
    }),
    pipeline.on('retry_scheduled', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'retry_scheduled',
        jobId: ev.job.id,
        summary: `Retry in ${ev.delayMs}ms (${ev.error.code})`,
      });
    }),
    pipeline.on('reconciled', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'reconciled',
        summary: `completed=${ev.report.reconciledCompleted} failed=${ev.report.reconciledFailed} reattached=${ev.report.reattachedRunning} stale=${ev.report.recoveredStale} orphans=${ev.report.cancelledOrphans}`,
      });
    }),
    pipeline.on('storage_recovered', (ev) => {
      push({
        timestamp: clock.now(),
        event: 'storage_recovered',
        summary: redactErrorMessage(ev.reason),
      });
    }),
  );

  return {
    getEvents(): DiagnosticEventRecord[] {
      return [...events];
    },

    async exportSnapshot(): Promise<DiagnosticsSnapshot> {
      const [capabilities, jobs] = await Promise.all([
        pipeline.getCapabilities(),
        pipeline.listJobs(),
      ]);

      const jobCounts: Partial<Record<JobStatus, number>> = {};
      for (const job of jobs) {
        jobCounts[job.status] = (jobCounts[job.status] ?? 0) + 1;
      }

      return {
        exportedAt: clock.now(),
        pipelineId: pipeline.pipelineId,
        capabilities,
        jobCounts,
        jobs: jobs.map(sanitizeJob),
        events: [...events],
      };
    },

    clear(): void {
      events.length = 0;
    },

    dispose(): void {
      for (const unsub of unsubscribers) {
        unsub();
      }
      unsubscribers.length = 0;
    },
  };
}
