import {
  type Clock,
  type FileStagerAdapter,
  type ProcessorAdapter,
  type StorageAdapter,
  systemClock,
  type TransportAdapter,
  type TransportProgressEvent,
  type TransportStateChangeEvent,
  type TransportUploadContext,
} from './adapters';
import { isRetryableError, MediaPipelineError, normalizeError, parseRetryAfterMs } from './errors';
import { PipelineEventBus, type PipelineEventListener } from './event-bus';
import {
  type ReconcilerDeps,
  reconcilePipeline,
  type VerifyResponseContext,
  type VerifyResponseFn,
} from './reconciler';
import { redactHeaders } from './redaction';
import { computeRetryDelayMs, DEFAULT_RETRY_POLICY } from './retry-policy';
import { DEFAULT_MAX_CONCURRENCY, JobScheduler } from './scheduler';
import { assertTransition, isTerminalStatus } from './state-machine';
import {
  DEFAULT_PIPELINE_ID,
  type EnqueueJobInput,
  type JobStatus,
  type ListJobsFilter,
  type MediaDestination,
  type MediaJob,
  type MediaTransferRecord,
  type PipelineEventName,
  type PlatformCapabilities,
  type ReconciliationReport,
  type ResolvedUploadRequest,
  type RetentionPolicy,
  type RetryPolicy,
  type StagingMode,
} from './types';

export type { VerifyResponseContext, VerifyResponseFn };

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  completedTtlMs: 7 * 24 * 60 * 60 * 1_000, // 7 days
  maxCompletedJobs: 500,
};

export const DEFAULT_PREPARE_CONCURRENCY = 2;

class PrepareSemaphore {
  private active = 0;
  private readonly max: number;
  private readonly waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];

  constructor(max: number) {
    if (!Number.isFinite(max) || max < 1) {
      throw new RangeError(`prepareConcurrency must be a finite number >= 1, received ${max}`);
    }
    this.max = Math.floor(max);
  }

  async acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      throw new MediaPipelineError({ code: 'CANCELLED', message: 'Processing cancelled' });
    }
    if (this.active < this.max) {
      this.active += 1;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waiters.findIndex((w) => w.resolve === entry.resolve);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(new MediaPipelineError({ code: 'CANCELLED', message: 'Processing cancelled' }));
      };
      const entry = {
        resolve: () => {
          signal.removeEventListener('abort', onAbort);
          this.active += 1;
          resolve();
        },
        reject: (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(entry);
    });
  }

  release(): void {
    if (this.active > 0) {
      this.active -= 1;
    }
    const next = this.waiters.shift();
    next?.resolve();
  }
}

const MAX_RESPONSE_BODY_SAFE_CHARS = 16 * 1024;
const ALLOWED_SOURCE_SCHEMES_REGEX = /^(file|content):\/\//i;
const PHOTOKIT_SCHEME_REGEX = /^ph:\/\//i;
const PATH_TRAVERSAL_REGEX = /(^|[\\/])\.\.([\\/]|$)/;
const NON_DURABLE_PATH_REGEX = /\/(tmp|temp|cache|caches|inbox)\//i;
const SCHEDULABLE_STATUSES: JobStatus[] = ['queued', 'ready', 'retry_wait'];

export type ResolveRequestFn = (job: MediaJob) => Promise<ResolvedUploadRequest>;

export interface DisposeOptions {
  cancelActive?: boolean;
}

export interface CorePipelineOptions {
  pipelineId?: string;
  storage: StorageAdapter;
  transport: TransportAdapter;
  stager?: FileStagerAdapter;
  processors?: ProcessorAdapter[];
  concurrency?: number;
  prepareConcurrency?: number;
  retry?: Partial<RetryPolicy>;
  retention?: Partial<RetentionPolicy>;
  stagingMode?: StagingMode;
  resolveRequest?: ResolveRequestFn;
  verifyResponse?: VerifyResponseFn;
  clock?: Clock;
  rng?: () => number;
  idGenerator?: () => string;
  onListenerError?: (event: PipelineEventName, error: unknown) => void;
}

export interface MediaPipeline {
  readonly pipelineId: string;
  initialize(): Promise<ReconciliationReport>;
  dispose(options?: DisposeOptions): Promise<void>;
  enqueue(input: EnqueueJobInput): Promise<MediaJob>;
  getJob(jobId: string): Promise<MediaJob | null>;
  listJobs(filter?: ListJobsFilter): Promise<MediaJob[]>;
  cancel(jobId: string): Promise<void>;
  retry(jobId: string): Promise<MediaJob>;
  reconcile(): Promise<ReconciliationReport>;
  getCapabilities(): Promise<PlatformCapabilities>;
  on<K extends PipelineEventName>(event: K, listener: PipelineEventListener<K>): () => void;
}

let fallbackIdCounter = 0;

function defaultIdGenerator(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') {
    return randomUUID.call(globalThis.crypto);
  }
  fallbackIdCounter += 1;
  const rand = Math.random().toString(16).slice(2, 10);
  return `mp-${Date.now().toString(16)}-${fallbackIdCounter.toString(16)}-${rand}`;
}

function safeDecodeUri(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function validateEnqueueInput(input: EnqueueJobInput, hasResolveRequest: boolean): void {
  const { source, destination } = input;

  if (!source || typeof source.uri !== 'string' || source.uri.trim().length === 0) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'source.uri must be a non-empty string',
    });
  }

  const rawUri = source.uri.trim();

  if (PHOTOKIT_SCHEME_REGEX.test(rawUri)) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'iOS PhotoKit ph:// URIs are not supported in v0.1; export to a file:// URI first',
    });
  }

  const decodedUri = safeDecodeUri(rawUri);
  if (PATH_TRAVERSAL_REGEX.test(rawUri) || PATH_TRAVERSAL_REGEX.test(decodedUri)) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'source.uri must not contain path traversal segments (..)',
    });
  }

  if (!ALLOWED_SOURCE_SCHEMES_REGEX.test(rawUri)) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'source.uri must use a supported scheme (file:// or content://)',
    });
  }

  if (typeof source.fileName !== 'string' || source.fileName.trim().length === 0) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'source.fileName must be a non-empty string',
    });
  }

  if (typeof source.mimeType !== 'string' || source.mimeType.trim().length === 0) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'source.mimeType must be a non-empty string',
    });
  }

  if (
    !hasResolveRequest &&
    (!destination || typeof destination.url !== 'string' || destination.url.trim().length === 0)
  ) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: 'destination.url is required when resolveRequest is not configured',
    });
  }
}

function shouldStageUri(uri: string, mode: StagingMode): boolean {
  if (mode === 'always') {
    return true;
  }
  if (mode === 'never') {
    return false;
  }
  return /^content:\/\//i.test(uri) || NON_DURABLE_PATH_REGEX.test(uri);
}

function sanitizeDestination(dest: MediaDestination): MediaDestination {
  const clean: MediaDestination = {};
  if (dest.url !== undefined) {
    clean.url = dest.url;
  }
  if (dest.method !== undefined) {
    clean.method = dest.method;
  }
  if (dest.uploadType !== undefined) {
    clean.uploadType = dest.uploadType;
  }
  if (dest.fieldName !== undefined) {
    clean.fieldName = dest.fieldName;
  }
  return clean;
}

function findHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function truncateSafeBody(body: string | undefined): string | undefined {
  if (body === undefined) {
    return undefined;
  }
  return body.length > MAX_RESPONSE_BODY_SAFE_CHARS
    ? body.slice(0, MAX_RESPONSE_BODY_SAFE_CHARS)
    : body;
}

export function createCorePipeline(options: CorePipelineOptions): MediaPipeline {
  const pipelineId = options.pipelineId ?? DEFAULT_PIPELINE_ID;
  const storage = options.storage;
  const transport = options.transport;
  const stager = options.stager;
  const processors = options.processors ?? [];
  const concurrency = options.concurrency ?? DEFAULT_MAX_CONCURRENCY;
  const prepareConcurrency = options.prepareConcurrency ?? DEFAULT_PREPARE_CONCURRENCY;
  const prepareSemaphore = new PrepareSemaphore(prepareConcurrency);
  const defaultStagingMode: StagingMode = options.stagingMode ?? 'auto';
  const resolveRequest = options.resolveRequest;
  const verifyResponse = options.verifyResponse;
  const clock = options.clock ?? systemClock;
  const rng = options.rng;
  const generateId = options.idGenerator ?? defaultIdGenerator;

  const retryPolicy: RetryPolicy = {
    ...DEFAULT_RETRY_POLICY,
    ...options.retry,
  };
  const retentionPolicy: RetentionPolicy = {
    ...DEFAULT_RETENTION_POLICY,
    ...options.retention,
  };

  const eventBus = new PipelineEventBus(
    options.onListenerError ? { onListenerError: options.onListenerError } : undefined,
  );

  let initialized = false;
  let disposed = false;
  let unsubTransportProgress: (() => void) | undefined;
  let unsubTransportStateChange: (() => void) | undefined;
  let unsubStorageRecovered: (() => void) | undefined;

  const activeNativeTasks = new Map<string, string>(); // jobId -> nativeTaskId
  const activeUploadingJobs = new Set<string>(); // synchronous gate for progress events
  const activeProcessors = new Map<string, AbortController>();
  const jobChains = new Map<string, Promise<void>>();

  const scheduler = new JobScheduler({
    maxConcurrency: concurrency,
    clock,
    onDispatch: (job) => {
      void runExclusive(job.id, () => executeJob(job.id));
    },
  });

  function runExclusive<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
    const prev = jobChains.get(jobId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => {
        if (jobChains.get(jobId) === tail) {
          jobChains.delete(jobId);
        }
      },
      () => {
        if (jobChains.get(jobId) === tail) {
          jobChains.delete(jobId);
        }
      },
    );
    jobChains.set(jobId, tail);
    return next;
  }

  async function cleanupWorkingFile(
    workingUri: string | undefined,
    sourceUri: string,
  ): Promise<void> {
    if (!stager || !workingUri || workingUri === sourceUri) {
      return;
    }
    try {
      await stager.deleteWorkingFile(workingUri);
    } catch {
      // Best-effort cleanup
    }
  }

  async function applyFailureOrRetry(
    job: MediaJob,
    error: MediaPipelineError,
    attemptNumber: number,
  ): Promise<void> {
    const nowMs = clock.now();
    const delayMs = isRetryableError(error)
      ? computeRetryDelayMs(attemptNumber, retryPolicy, error.retryAfterMs, rng)
      : null;

    activeUploadingJobs.delete(job.id);
    activeNativeTasks.delete(job.id);

    if (delayMs !== null) {
      const nextAttemptAt = nowMs + delayMs;
      assertTransition(job.status, 'retry_wait');
      const updated = await storage.updateJobStatus(pipelineId, {
        id: job.id,
        status: 'retry_wait',
        attemptCount: attemptNumber,
        nextAttemptAt,
        lastErrorCode: error.code,
        lastErrorMessageSafe: error.message,
        updatedAt: nowMs,
      });
      scheduler.releaseSlot(job.id);
      if (updated) {
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: job.id,
          from: job.status,
          to: 'retry_wait',
          job: updated,
        });
        eventBus.emit('retry_scheduled', {
          pipelineId,
          job: updated,
          nextAttemptAt,
          delayMs,
          error,
        });
        if (!disposed) {
          scheduler.schedule(updated);
        }
      }
      return;
    }

    assertTransition(job.status, 'failed');
    const updated = await storage.updateJobStatus(pipelineId, {
      id: job.id,
      status: 'failed',
      attemptCount: attemptNumber,
      nextAttemptAt: null,
      lastErrorCode: error.code,
      lastErrorMessageSafe: error.message,
      updatedAt: nowMs,
    });
    scheduler.releaseSlot(job.id);
    if (updated) {
      eventBus.emit('status_changed', {
        pipelineId,
        jobId: job.id,
        from: job.status,
        to: 'failed',
        job: updated,
      });
      eventBus.emit('failed', {
        pipelineId,
        job: updated,
        error,
      });
    }
  }

  async function executeJob(jobId: string): Promise<void> {
    if (disposed) {
      scheduler.releaseSlot(jobId);
      return;
    }

    let job = await storage.getJob(pipelineId, jobId);
    if (!job || isTerminalStatus(job.status)) {
      scheduler.releaseSlot(jobId);
      return;
    }

    // Step 1: Preparing (if processors configured) or direct transition to ready
    if (job.status === 'queued' || job.status === 'retry_wait') {
      if (processors.length > 0) {
        assertTransition(job.status, 'preparing');
        const preparingJob = await storage.updateJobStatus(pipelineId, {
          id: job.id,
          status: 'preparing',
          nextAttemptAt: null,
          updatedAt: clock.now(),
        });
        if (!preparingJob) {
          scheduler.releaseSlot(jobId);
          return;
        }
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: job.id,
          from: job.status,
          to: 'preparing',
          job: preparingJob,
        });
        job = preparingJob;

        const controller = new AbortController();
        activeProcessors.set(job.id, controller);
        let currentUri = job.workingUri ?? job.source.uri;
        // On retry_wait, if the previously prepared/staged working file disappeared, re-prepare from source.uri
        if (job.workingUri && stager?.fileExists) {
          const exists = await stager.fileExists(job.workingUri).catch(() => false);
          if (!exists) {
            currentUri = job.source.uri;
          }
        }
        let preparedSizeBytes = job.preparedSizeBytes;
        let acquiredPrepareSlot = false;

        try {
          await prepareSemaphore.acquire(controller.signal);
          acquiredPrepareSlot = true;
          for (const processor of processors) {
            const result = await processor.process({
              pipelineId,
              job,
              inputUri: currentUri,
              signal: controller.signal,
            });
            currentUri = result.workingUri;
            if (result.sizeBytes !== undefined) {
              preparedSizeBytes = result.sizeBytes;
            }
          }
        } catch (err: unknown) {
          activeProcessors.delete(job.id);
          if (controller.signal.aborted) {
            await cleanupWorkingFile(currentUri, job.source.uri);
            scheduler.cancelScheduled(jobId);
            scheduler.releaseSlot(jobId);
            return;
          }
          const latest = await storage.getJob(pipelineId, job.id);
          if (!latest || isTerminalStatus(latest.status)) {
            scheduler.cancelScheduled(jobId);
            scheduler.releaseSlot(jobId);
            return;
          }
          const normalized = normalizeError(err);
          const procError =
            normalized.code === 'UNKNOWN'
              ? new MediaPipelineError({
                  code: 'PROCESSING_FAILED',
                  message: normalized.message,
                  cause: err,
                })
              : normalized;
          await applyFailureOrRetry(latest, procError, Math.max(1, latest.attemptCount + 1));
          return;
        } finally {
          activeProcessors.delete(job.id);
          if (acquiredPrepareSlot) {
            prepareSemaphore.release();
          }
        }

        // Re-check if cancelled while processors ran
        const afterProc = await storage.getJob(pipelineId, job.id);
        if (controller.signal.aborted || !afterProc || isTerminalStatus(afterProc.status)) {
          await cleanupWorkingFile(currentUri, job.source.uri);
          scheduler.releaseSlot(jobId);
          return;
        }

        assertTransition(afterProc.status, 'ready');
        const readyUpdate: Parameters<StorageAdapter['updateJobStatus']>[1] = {
          id: job.id,
          status: 'ready',
          workingUri: currentUri,
          updatedAt: clock.now(),
        };
        if (preparedSizeBytes !== undefined) {
          readyUpdate.preparedSizeBytes = preparedSizeBytes;
        }
        const readyJob = await storage.updateJobStatus(pipelineId, readyUpdate);
        if (!readyJob) {
          scheduler.releaseSlot(jobId);
          return;
        }
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: job.id,
          from: afterProc.status,
          to: 'ready',
          job: readyJob,
        });
        job = readyJob;
      } else {
        assertTransition(job.status, 'ready');
        const readyJob = await storage.updateJobStatus(pipelineId, {
          id: job.id,
          status: 'ready',
          nextAttemptAt: null,
          updatedAt: clock.now(),
        });
        if (!readyJob) {
          scheduler.releaseSlot(jobId);
          return;
        }
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: job.id,
          from: job.status,
          to: 'ready',
          job: readyJob,
        });
        job = readyJob;
      }
    }

    if (job.status !== 'ready') {
      scheduler.releaseSlot(jobId);
      return;
    }

    // Step 2: Persist `uploading` BEFORE resolving secrets or dispatching native transfer
    const nextAttempt = job.attemptCount + 1;
    assertTransition(job.status, 'uploading');
    const uploadingJob = await storage.updateJobStatus(pipelineId, {
      id: job.id,
      status: 'uploading',
      attemptCount: nextAttempt,
      nextAttemptAt: null,
      updatedAt: clock.now(),
    });
    if (!uploadingJob) {
      scheduler.releaseSlot(jobId);
      return;
    }

    activeUploadingJobs.add(job.id);
    eventBus.emit('status_changed', {
      pipelineId,
      jobId: job.id,
      from: job.status,
      to: 'uploading',
      job: uploadingJob,
    });

    const attemptId = generateId();
    await storage.recordAttempt(pipelineId, {
      id: attemptId,
      pipelineId,
      jobId: job.id,
      attemptNumber: nextAttempt,
      startedAt: clock.now(),
    });

    // Step 3: Resolve ephemeral request in memory (NEVER persisted to storage)
    let resolvedRequest: ResolvedUploadRequest;
    try {
      if (resolveRequest) {
        resolvedRequest = await resolveRequest(uploadingJob);
      } else {
        const destUrl = uploadingJob.destination.url;
        if (!destUrl) {
          throw new MediaPipelineError({
            code: 'INVALID_SOURCE',
            message: 'destination.url is required when resolveRequest is not configured',
          });
        }
        resolvedRequest = {
          url: destUrl,
          method: uploadingJob.destination.method ?? 'POST',
        };
      }
    } catch (err: unknown) {
      const latest = await storage.getJob(pipelineId, job.id);
      if (!latest || isTerminalStatus(latest.status)) {
        activeUploadingJobs.delete(job.id);
        scheduler.releaseSlot(jobId);
        return;
      }
      await applyFailureOrRetry(latest, normalizeError(err), nextAttempt);
      return;
    }

    // Re-check if cancelled or disposed while resolveRequest was awaiting
    const beforeUpload = await storage.getJob(pipelineId, job.id);
    if (disposed || !beforeUpload || isTerminalStatus(beforeUpload.status)) {
      activeUploadingJobs.delete(job.id);
      scheduler.releaseSlot(jobId);
      return;
    }

    // Step 4: Dispatch native transfer
    const uploadContext: TransportUploadContext = {
      pipelineId,
      job: uploadingJob,
      fileUri: uploadingJob.workingUri ?? uploadingJob.source.uri,
      request: resolvedRequest,
      uploadType: uploadingJob.destination.uploadType ?? 'binary',
      captureResponse: Boolean(verifyResponse),
    };
    if (uploadingJob.destination.fieldName !== undefined) {
      uploadContext.fieldName = uploadingJob.destination.fieldName;
    }

    try {
      const { nativeTaskId } = await transport.upload(uploadContext);
      activeNativeTasks.set(job.id, nativeTaskId);

      const nowMs = clock.now();
      const totalBytes = uploadingJob.preparedSizeBytes ?? uploadingJob.source.sizeBytes ?? 0;
      const transferRecord: MediaTransferRecord = {
        id: generateId(),
        pipelineId,
        jobId: job.id,
        platform: 'custom',
        nativeTaskId,
        nativeStatus: 'running',
        bytesSent: 0,
        totalBytes,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      await storage.upsertTransfer(pipelineId, transferRecord);

      // If cancelled while transport.upload() was awaiting, cancel immediately
      const afterUploadStart = await storage.getJob(pipelineId, job.id);
      if (!afterUploadStart || afterUploadStart.status === 'cancelled') {
        activeNativeTasks.delete(job.id);
        activeUploadingJobs.delete(job.id);
        await transport.cancel(pipelineId, nativeTaskId);
        scheduler.releaseSlot(jobId);
      }
    } catch (err: unknown) {
      const latest = await storage.getJob(pipelineId, job.id);
      if (!latest || isTerminalStatus(latest.status)) {
        activeUploadingJobs.delete(job.id);
        scheduler.releaseSlot(jobId);
        return;
      }
      await applyFailureOrRetry(latest, normalizeError(err), nextAttempt);
    }
  }

  function handleTransportProgress(event: TransportProgressEvent): void {
    if (disposed || event.pipelineId !== pipelineId) {
      return;
    }
    if (!activeUploadingJobs.has(event.jobId)) {
      return;
    }
    const trackedTaskId = activeNativeTasks.get(event.jobId);
    if (trackedTaskId !== undefined && trackedTaskId !== event.nativeTaskId) {
      return;
    }

    const fraction =
      event.totalBytes > 0 ? Math.min(1, Math.max(0, event.bytesSent / event.totalBytes)) : 0;
    eventBus.emit('progress', {
      pipelineId,
      jobId: event.jobId,
      bytesSent: event.bytesSent,
      totalBytes: event.totalBytes,
      fraction,
    });
  }

  function handleTransportStateChange(event: TransportStateChangeEvent): void {
    if (disposed || event.pipelineId !== pipelineId) {
      return;
    }
    void runExclusive(event.jobId, () => processTransferStateChange(event));
  }

  async function processTransferStateChange(event: TransportStateChangeEvent): Promise<void> {
    if (disposed) {
      return;
    }

    const job = await storage.getJob(pipelineId, event.jobId);
    if (!job || isTerminalStatus(job.status) || job.status !== 'uploading') {
      return;
    }

    const trackedTaskId = activeNativeTasks.get(event.jobId);
    if (trackedTaskId !== undefined && trackedTaskId !== event.nativeTaskId) {
      return;
    }

    const nowMs = clock.now();
    const existingTransfer = await storage.getLatestTransferForJob(pipelineId, event.jobId);
    const updatedTransfer: MediaTransferRecord = {
      id: existingTransfer?.id ?? generateId(),
      pipelineId,
      jobId: event.jobId,
      platform: existingTransfer?.platform ?? 'custom',
      nativeTaskId: event.nativeTaskId,
      nativeStatus: event.status,
      bytesSent: existingTransfer?.bytesSent ?? 0,
      totalBytes:
        existingTransfer?.totalBytes ?? job.preparedSizeBytes ?? job.source.sizeBytes ?? 0,
      createdAt: existingTransfer?.createdAt ?? nowMs,
      updatedAt: nowMs,
    };
    if (event.httpStatus !== undefined) {
      updatedTransfer.httpStatus = event.httpStatus;
    }
    if (event.responseHeaders !== undefined) {
      updatedTransfer.responseHeadersSafe = redactHeaders(event.responseHeaders);
    }
    const safeBody = truncateSafeBody(event.responseBody);
    if (safeBody !== undefined) {
      updatedTransfer.responseBodySafe = safeBody;
    }
    if (event.errorCode !== undefined) {
      updatedTransfer.errorCode = event.errorCode;
    }
    if (event.errorMessage !== undefined) {
      updatedTransfer.errorMessageSafe = normalizeError({
        code: event.errorCode ?? 'UNKNOWN',
        message: event.errorMessage,
      }).message;
    }
    await storage.upsertTransfer(pipelineId, updatedTransfer);

    if (event.status === 'completed') {
      activeUploadingJobs.delete(job.id);
      activeNativeTasks.delete(job.id);

      const originalWorkingUri = job.workingUri;
      let currentJob = job;

      if (verifyResponse) {
        assertTransition(currentJob.status, 'verifying');
        const verifyingJob = await storage.updateJobStatus(pipelineId, {
          id: currentJob.id,
          status: 'verifying',
          updatedAt: clock.now(),
        });
        if (!verifyingJob) {
          scheduler.releaseSlot(job.id);
          return;
        }
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: currentJob.id,
          from: currentJob.status,
          to: 'verifying',
          job: verifyingJob,
        });
        currentJob = verifyingJob;

        try {
          const verifyCtx: VerifyResponseContext = {
            job: currentJob,
            httpStatus: event.httpStatus ?? 200,
            headers: event.responseHeaders ?? {},
          };
          if (event.responseBody !== undefined) {
            verifyCtx.body = event.responseBody;
          }
          await verifyResponse(verifyCtx);
        } catch (err: unknown) {
          const latest = await storage.getJob(pipelineId, job.id);
          if (!latest || isTerminalStatus(latest.status)) {
            scheduler.releaseSlot(job.id);
            return;
          }
          await applyFailureOrRetry(latest, normalizeError(err), Math.max(1, latest.attemptCount));
          return;
        }

        // Re-check if cancelled during verifyResponse
        const afterVerify = await storage.getJob(pipelineId, job.id);
        if (!afterVerify || isTerminalStatus(afterVerify.status)) {
          scheduler.releaseSlot(job.id);
          return;
        }
        currentJob = afterVerify;
      }

      assertTransition(currentJob.status, 'completed');
      const completedJob = await storage.updateJobStatus(pipelineId, {
        id: currentJob.id,
        status: 'completed',
        workingUri: null,
        nextAttemptAt: null,
        lastErrorCode: null,
        lastErrorMessageSafe: null,
        updatedAt: clock.now(),
      });
      await cleanupWorkingFile(originalWorkingUri, currentJob.source.uri);
      scheduler.cancelScheduled(job.id);
      scheduler.releaseSlot(job.id);

      if (completedJob) {
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: currentJob.id,
          from: currentJob.status,
          to: 'completed',
          job: completedJob,
        });
        const completedPayload: {
          pipelineId: string;
          job: MediaJob;
          httpStatus?: number;
        } = {
          pipelineId,
          job: completedJob,
        };
        if (event.httpStatus !== undefined) {
          completedPayload.httpStatus = event.httpStatus;
        }
        eventBus.emit('completed', completedPayload);
      }
      return;
    }

    if (event.status === 'failed') {
      const retryAfterHeader = findHeaderCaseInsensitive(event.responseHeaders, 'retry-after');
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);
      const errorInput: {
        code?: TransportStateChangeEvent['errorCode'];
        message?: string;
        httpStatus?: number;
        retryAfterMs?: number;
      } = {};
      if (event.errorCode !== undefined) {
        errorInput.code = event.errorCode;
      }
      if (event.errorMessage !== undefined) {
        errorInput.message = event.errorMessage;
      }
      if (event.httpStatus !== undefined) {
        errorInput.httpStatus = event.httpStatus;
      }
      if (retryAfterMs !== undefined) {
        errorInput.retryAfterMs = retryAfterMs;
      }
      const error = normalizeError(errorInput);
      await applyFailureOrRetry(job, error, Math.max(1, job.attemptCount));
      return;
    }

    if (event.status === 'cancelled') {
      activeUploadingJobs.delete(job.id);
      activeNativeTasks.delete(job.id);
      const originalWorkingUri = job.workingUri;

      assertTransition(job.status, 'cancelled');
      const cancelledJob = await storage.updateJobStatus(pipelineId, {
        id: job.id,
        status: 'cancelled',
        workingUri: null,
        nextAttemptAt: null,
        updatedAt: clock.now(),
      });
      await cleanupWorkingFile(originalWorkingUri, job.source.uri);
      scheduler.cancelScheduled(job.id);
      scheduler.releaseSlot(job.id);

      if (cancelledJob) {
        eventBus.emit('status_changed', {
          pipelineId,
          jobId: job.id,
          from: job.status,
          to: 'cancelled',
          job: cancelledJob,
        });
        eventBus.emit('cancelled', {
          pipelineId,
          job: cancelledJob,
        });
      }
    }
  }

  function buildReconcilerDeps(includeRetention: boolean): ReconcilerDeps {
    const deps: ReconcilerDeps = {
      pipelineId,
      storage,
      transport,
      eventBus,
      retryPolicy,
      clock,
      onReattach: (job, nativeTaskId) => {
        activeNativeTasks.set(job.id, nativeTaskId);
        activeUploadingJobs.add(job.id);
        // Occupy a concurrency slot without dispatching a duplicate native upload
        scheduler.schedule(job, () => {});
      },
    };
    if (stager !== undefined) {
      deps.stager = stager;
    }
    if (rng !== undefined) {
      deps.rng = rng;
    }
    if (includeRetention) {
      deps.retention = retentionPolicy;
    }
    if (verifyResponse !== undefined) {
      deps.verifyResponse = verifyResponse;
    }
    return deps;
  }

  async function schedulePendingJobs(): Promise<void> {
    if (disposed) {
      return;
    }
    const schedulable = await storage.listJobs(pipelineId, {
      statuses: SCHEDULABLE_STATUSES,
    });
    for (const job of schedulable) {
      if (!scheduler.isActive(job.id)) {
        scheduler.schedule(job);
      }
    }
  }

  return {
    pipelineId,

    async initialize(): Promise<ReconciliationReport> {
      if (disposed) {
        throw new MediaPipelineError({
          code: 'STORAGE_ERROR',
          message: 'Cannot initialize a disposed MediaPipeline instance',
        });
      }

      await storage.initialize(pipelineId, { retention: retentionPolicy });

      if (!unsubStorageRecovered && storage.onStorageRecovered) {
        unsubStorageRecovered = storage.onStorageRecovered(pipelineId, (event) => {
          if (event.pipelineId !== pipelineId) {
            return;
          }
          eventBus.emit('storage_recovered', event);
        });
      }
      if (!unsubTransportProgress) {
        unsubTransportProgress = transport.onProgress(handleTransportProgress);
      }
      if (!unsubTransportStateChange) {
        unsubTransportStateChange = transport.onStateChange(handleTransportStateChange);
      }

      const report = await reconcilePipeline(buildReconcilerDeps(true));
      initialized = true;

      await schedulePendingJobs();
      return report;
    },

    async dispose(disposeOptions?: DisposeOptions): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;

      unsubStorageRecovered?.();
      unsubStorageRecovered = undefined;
      unsubTransportProgress?.();
      unsubTransportProgress = undefined;
      unsubTransportStateChange?.();
      unsubTransportStateChange = undefined;

      scheduler.dispose();

      for (const controller of activeProcessors.values()) {
        controller.abort();
      }
      activeProcessors.clear();
      activeUploadingJobs.clear();
      eventBus.clear();

      if (disposeOptions?.cancelActive === true) {
        const tasksToCancel = [...activeNativeTasks.values()];
        activeNativeTasks.clear();
        await Promise.allSettled(
          tasksToCancel.map((nativeTaskId) => transport.cancel(pipelineId, nativeTaskId)),
        );
      } else {
        activeNativeTasks.clear();
      }
    },

    async enqueue(input: EnqueueJobInput): Promise<MediaJob> {
      validateEnqueueInput(input, Boolean(resolveRequest));

      const jobId = input.id ?? generateId();

      // Fast-path idempotency check before doing any file staging I/O
      if (input.id !== undefined) {
        const existing = await storage.getJob(pipelineId, input.id);
        if (existing) {
          return existing;
        }
      }

      const stagingMode = input.stagingMode ?? defaultStagingMode;
      let workingUri: string | undefined;
      let preparedSizeBytes: number | undefined;

      if (stager && shouldStageUri(input.source.uri, stagingMode)) {
        const staged = await stager.stageSourceFile(pipelineId, jobId, input.source.uri);
        workingUri = staged.workingUri;
        preparedSizeBytes = staged.sizeBytes;
      }

      const nowMs = clock.now();
      const candidateJob: MediaJob = {
        id: jobId,
        pipelineId,
        status: 'queued',
        priority: input.priority ?? 0,
        source: { ...input.source },
        destination: sanitizeDestination(input.destination),
        attemptCount: 0,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      if (workingUri !== undefined) {
        candidateJob.workingUri = workingUri;
      }
      if (preparedSizeBytes !== undefined) {
        candidateJob.preparedSizeBytes = preparedSizeBytes;
      }
      if (input.metadata !== undefined) {
        candidateJob.metadata = { ...input.metadata };
      }

      const { inserted, job } = await storage.insertJobIfAbsent(pipelineId, candidateJob);
      if (!inserted) {
        // Concurrent duplicate enqueue won the race; clean up our unused staged file
        await cleanupWorkingFile(workingUri, input.source.uri);
        return job;
      }

      eventBus.emit('enqueued', { pipelineId, job });

      if (initialized && !disposed) {
        scheduler.schedule(job);
      }

      return job;
    },

    async getJob(jobId: string): Promise<MediaJob | null> {
      return storage.getJob(pipelineId, jobId);
    },

    async listJobs(filter?: ListJobsFilter): Promise<MediaJob[]> {
      return storage.listJobs(pipelineId, filter);
    },

    async cancel(jobId: string): Promise<void> {
      // Immediately suppress progress events, cancel pending schedule, and abort any in-flight
      // processor BEFORE awaiting runExclusive (which executeJob holds while awaiting processors).
      activeUploadingJobs.delete(jobId);
      scheduler.cancelScheduled(jobId);
      activeProcessors.get(jobId)?.abort();
      activeProcessors.delete(jobId);

      await runExclusive(jobId, async () => {
        const job = await storage.getJob(pipelineId, jobId);
        if (!job || isTerminalStatus(job.status)) {
          return;
        }

        scheduler.cancelScheduled(jobId);
        activeProcessors.get(jobId)?.abort();
        activeProcessors.delete(jobId);

        const originalWorkingUri = job.workingUri;
        assertTransition(job.status, 'cancelled');
        const cancelledJob = await storage.updateJobStatus(pipelineId, {
          id: jobId,
          status: 'cancelled',
          workingUri: null,
          nextAttemptAt: null,
          updatedAt: clock.now(),
        });

        const nativeTaskId = activeNativeTasks.get(jobId);
        activeNativeTasks.delete(jobId);
        if (nativeTaskId !== undefined) {
          await transport.cancel(pipelineId, nativeTaskId);
        }

        await cleanupWorkingFile(originalWorkingUri, job.source.uri);
        scheduler.releaseSlot(jobId);

        if (cancelledJob) {
          eventBus.emit('status_changed', {
            pipelineId,
            jobId,
            from: job.status,
            to: 'cancelled',
            job: cancelledJob,
          });
          eventBus.emit('cancelled', {
            pipelineId,
            job: cancelledJob,
          });
        }
      });
    },

    async retry(jobId: string): Promise<MediaJob> {
      return runExclusive(jobId, async () => {
        const job = await storage.getJob(pipelineId, jobId);
        if (!job) {
          throw new MediaPipelineError({
            code: 'INVALID_SOURCE',
            message: `Job not found: ${jobId}`,
          });
        }

        assertTransition(job.status, 'queued');
        const requeued = await storage.updateJobStatus(pipelineId, {
          id: jobId,
          status: 'queued',
          attemptCount: 0,
          nextAttemptAt: null,
          lastErrorCode: null,
          lastErrorMessageSafe: null,
          updatedAt: clock.now(),
        });
        if (!requeued) {
          throw new MediaPipelineError({
            code: 'STORAGE_ERROR',
            message: `Failed to update job for retry: ${jobId}`,
          });
        }

        eventBus.emit('status_changed', {
          pipelineId,
          jobId,
          from: job.status,
          to: 'queued',
          job: requeued,
        });

        if (initialized && !disposed) {
          scheduler.schedule(requeued);
        }

        return requeued;
      });
    },

    async reconcile(): Promise<ReconciliationReport> {
      const report = await reconcilePipeline(buildReconcilerDeps(false));
      await schedulePendingJobs();
      return report;
    },

    async getCapabilities(): Promise<PlatformCapabilities> {
      if (transport.getPlatformCapabilities) {
        return transport.getPlatformCapabilities();
      }
      return {
        platform: 'custom',
        osVersion: 'unknown',
        supportsBackground: transport.capabilities.supportsBackground,
        supportsPause: transport.capabilities.supportsPause,
        supportsMultipart: transport.capabilities.supportsMultipart,
        maxRecommendedConcurrency: concurrency,
      };
    },

    on<K extends PipelineEventName>(event: K, listener: PipelineEventListener<K>): () => void {
      return eventBus.on(event, listener);
    },
  };
}
