import type { MediaPipelineErrorCode } from './errors';
import type {
  JobStatus,
  ListJobsFilter,
  MediaAttemptRecord,
  MediaJob,
  MediaTransferRecord,
  NativeTransferStatus,
  PlatformCapabilities,
  ResolvedUploadRequest,
  RetentionPolicy,
  UploadType,
} from './types';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, delayMs) => globalThis.setTimeout(fn, delayMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export interface StagedFileResult {
  workingUri: string;
  sizeBytes: number;
}

export interface FileStagerAdapter {
  stageSourceFile(pipelineId: string, jobId: string, sourceUri: string): Promise<StagedFileResult>;
  deleteWorkingFile(workingUri: string): Promise<void>;
  fileExists?(uri: string): Promise<boolean>;
}

export interface StorageInitConfig {
  retention?: RetentionPolicy;
}

export interface InsertJobResult {
  inserted: boolean;
  job: MediaJob;
}

export interface JobStatusUpdate {
  id: string;
  status: JobStatus;
  workingUri?: string | null;
  preparedSizeBytes?: number;
  attemptCount?: number;
  nextAttemptAt?: number | null;
  lastErrorCode?: MediaPipelineErrorCode | null;
  lastErrorMessageSafe?: string | null;
  updatedAt: number;
}

export interface StorageAdapter {
  initialize(pipelineId: string, config?: StorageInitConfig): Promise<void>;
  insertJobIfAbsent(pipelineId: string, job: MediaJob): Promise<InsertJobResult>;
  updateJobStatus(pipelineId: string, update: JobStatusUpdate): Promise<MediaJob | null>;
  getJob(pipelineId: string, id: string): Promise<MediaJob | null>;
  listJobs(pipelineId: string, filter?: ListJobsFilter): Promise<MediaJob[]>;
  deleteJobs(pipelineId: string, ids: string[]): Promise<void>;
  upsertTransfer(pipelineId: string, transfer: MediaTransferRecord): Promise<void>;
  getLatestTransferForJob(pipelineId: string, jobId: string): Promise<MediaTransferRecord | null>;
  listTransfersForPipeline(pipelineId: string): Promise<MediaTransferRecord[]>;
  recordAttempt(pipelineId: string, attempt: MediaAttemptRecord): Promise<void>;
  listAttemptsForJob(pipelineId: string, jobId: string): Promise<MediaAttemptRecord[]>;
  prune(pipelineId: string, retention: RetentionPolicy, nowMs: number): Promise<number>;
  onStorageRecovered?(
    pipelineId: string,
    listener: (event: { pipelineId: string; reason: string; backupPath?: string }) => void,
  ): () => void;
}

export interface TransportCapabilities {
  supportsBackground: boolean;
  supportsPause: boolean;
  supportsMultipart: boolean;
}

export interface TransportProgressEvent {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  bytesSent: number;
  totalBytes: number;
}

export interface TransportStateChangeEvent {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  status: NativeTransferStatus;
  httpStatus?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  errorCode?: MediaPipelineErrorCode;
  errorMessage?: string;
}

export interface TransportUploadContext {
  pipelineId: string;
  job: MediaJob;
  fileUri: string;
  request: ResolvedUploadRequest;
  uploadType: UploadType;
  fieldName?: string;
  captureResponse: boolean;
  onProgress?: (event: TransportProgressEvent) => void;
}

export interface TransportStartResult {
  nativeTaskId: string;
}

export interface ActiveTransferSnapshot {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  nativeStatus: NativeTransferStatus;
  bytesSent: number;
  totalBytes: number;
  httpStatus?: number;
  responseHeadersSafe?: Record<string, string>;
  responseBodySafe?: string;
  errorCode?: MediaPipelineErrorCode;
  errorMessageSafe?: string;
}

export interface TransportAdapter {
  readonly capabilities: TransportCapabilities;
  upload(context: TransportUploadContext): Promise<TransportStartResult>;
  cancel(pipelineId: string, nativeTaskId: string): Promise<void>;
  getActiveTransfers(pipelineId: string): Promise<ActiveTransferSnapshot[]>;
  onProgress(listener: (event: TransportProgressEvent) => void): () => void;
  onStateChange(listener: (event: TransportStateChangeEvent) => void): () => void;
  getPlatformCapabilities?(): Promise<PlatformCapabilities>;
}

export interface ProcessorContext {
  pipelineId: string;
  job: MediaJob;
  inputUri: string;
  signal: AbortSignal;
}

export interface ProcessorResult {
  workingUri: string;
  mimeType?: string;
  fileName?: string;
  sizeBytes?: number;
  metadataModified?: boolean;
}

export interface ProcessorAdapter {
  readonly name: string;
  process(context: ProcessorContext): Promise<ProcessorResult>;
}
