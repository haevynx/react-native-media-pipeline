import type { MediaPipelineError, MediaPipelineErrorCode } from './errors';

export const DEFAULT_PIPELINE_ID = 'default';

export type JobStatus =
  | 'queued'
  | 'preparing'
  | 'ready'
  | 'uploading'
  | 'retry_wait'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'paused';

export type StagingMode = 'auto' | 'always' | 'never';

export type UploadMethod = 'POST' | 'PUT' | 'PATCH';

export type UploadType = 'binary' | 'multipart';

export type TransferPlatform = 'ios' | 'android' | 'memory' | 'custom';

export type NativeTransferStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export type AttemptOutcome = 'completed' | 'failed' | 'cancelled';

export interface MediaSource {
  uri: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
}

/**
 * Non-sensitive destination descriptor persisted in SQLite.
 * Must NEVER contain Authorization headers, cookies, API keys, or signed URL tokens.
 */
export interface MediaDestination {
  url?: string;
  method?: UploadMethod;
  uploadType?: UploadType;
  fieldName?: string;
}

/**
 * Ephemeral upload request resolved in memory right before each attempt.
 * Secrets returned here are never persisted to storage or emitted in logs.
 */
export interface ResolvedUploadRequest {
  url: string;
  method?: UploadMethod;
  headers?: Record<string, string>;
  fields?: Record<string, string>;
}

export interface MediaJob {
  id: string;
  pipelineId: string;
  status: JobStatus;
  priority: number;
  source: MediaSource;
  workingUri?: string;
  preparedSizeBytes?: number;
  destination: MediaDestination;
  metadata?: Record<string, unknown>;
  attemptCount: number;
  nextAttemptAt?: number;
  lastErrorCode?: MediaPipelineErrorCode;
  lastErrorMessageSafe?: string;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueJobInput {
  id?: string;
  source: MediaSource;
  destination: MediaDestination;
  priority?: number;
  metadata?: Record<string, unknown>;
  stagingMode?: StagingMode;
}

export interface ListJobsFilter {
  statuses?: JobStatus[];
  limit?: number;
  offset?: number;
}

export interface MediaTransferRecord {
  id: string;
  pipelineId: string;
  jobId: string;
  platform: TransferPlatform;
  nativeTaskId: string;
  nativeStatus: NativeTransferStatus;
  bytesSent: number;
  totalBytes: number;
  httpStatus?: number;
  responseHeadersSafe?: Record<string, string>;
  responseBodySafe?: string;
  errorCode?: MediaPipelineErrorCode;
  errorMessageSafe?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MediaAttemptRecord {
  id: string;
  pipelineId: string;
  jobId: string;
  attemptNumber: number;
  startedAt: number;
  finishedAt?: number;
  outcome?: AttemptOutcome;
  errorCode?: MediaPipelineErrorCode;
  httpStatus?: number;
}

export interface PlatformCapabilities {
  platform: TransferPlatform;
  osVersion: string;
  supportsBackground: boolean;
  supportsPause: boolean;
  supportsMultipart: boolean;
  maxRecommendedConcurrency: number;
}

export interface ReconciliationReport {
  pipelineId: string;
  reconciledCompleted: number;
  reconciledFailed: number;
  reattachedRunning: number;
  recoveredStale: number;
  cancelledOrphans: number;
  prunedJobs: number;
}

export interface RetentionPolicy {
  completedTtlMs: number;
  maxCompletedJobs: number;
}

export interface RetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
  backoff: 'exponential' | 'fixed';
}

export interface PipelineEvents {
  enqueued: {
    pipelineId: string;
    job: MediaJob;
  };
  status_changed: {
    pipelineId: string;
    jobId: string;
    from: JobStatus;
    to: JobStatus;
    job: MediaJob;
  };
  progress: {
    pipelineId: string;
    jobId: string;
    bytesSent: number;
    totalBytes: number;
    fraction: number;
  };
  completed: {
    pipelineId: string;
    job: MediaJob;
    httpStatus?: number;
  };
  failed: {
    pipelineId: string;
    job: MediaJob;
    error: MediaPipelineError;
  };
  cancelled: {
    pipelineId: string;
    job: MediaJob;
  };
  retry_scheduled: {
    pipelineId: string;
    job: MediaJob;
    nextAttemptAt: number;
    delayMs: number;
    error: MediaPipelineError;
  };
  reconciled: {
    pipelineId: string;
    report: ReconciliationReport;
  };
  storage_recovered: {
    pipelineId: string;
    reason: string;
    backupPath?: string;
  };
}

export type PipelineEventName = keyof PipelineEvents;
