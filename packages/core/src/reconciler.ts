import type {
  ActiveTransferSnapshot,
  Clock,
  FileStagerAdapter,
  StorageAdapter,
  TransportAdapter,
} from './adapters';
import { isRetryableError, MediaPipelineError, normalizeError, parseRetryAfterMs } from './errors';
import type { PipelineEventBus } from './event-bus';
import { computeRetryDelayMs } from './retry-policy';
import { assertTransition } from './state-machine';
import type {
  JobStatus,
  MediaJob,
  MediaTransferRecord,
  ReconciliationReport,
  RetentionPolicy,
  RetryPolicy,
} from './types';

export interface VerifyResponseContext {
  job: MediaJob;
  httpStatus: number;
  headers: Record<string, string>;
  body?: string;
}

export type VerifyResponseFn = (ctx: VerifyResponseContext) => Promise<void>;

export interface ReconcilerDeps {
  pipelineId: string;
  storage: StorageAdapter;
  transport: TransportAdapter;
  stager?: FileStagerAdapter;
  eventBus: PipelineEventBus;
  retryPolicy: RetryPolicy;
  clock: Clock;
  rng?: () => number;
  retention?: RetentionPolicy;
  verifyResponse?: VerifyResponseFn;
  onReattach?: (job: MediaJob, nativeTaskId: string) => void;
}

const NON_TERMINAL_STATUSES: JobStatus[] = [
  'queued',
  'preparing',
  'ready',
  'uploading',
  'retry_wait',
  'verifying',
  'paused',
];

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

async function cleanupWorkingFile(
  stager: FileStagerAdapter | undefined,
  workingUri: string | undefined,
  sourceUri: string,
): Promise<void> {
  if (!stager || !workingUri || workingUri === sourceUri) {
    return;
  }
  try {
    await stager.deleteWorkingFile(workingUri);
  } catch {
    // Best-effort cleanup; never fail a terminal transition if the temp file is already gone
  }
}

interface TransferOutcomeData {
  httpStatus?: number;
  responseHeadersSafe?: Record<string, string>;
  responseBodySafe?: string;
  errorCode?: MediaTransferRecord['errorCode'];
  errorMessageSafe?: string;
}

function buildErrorFromTransfer(transfer: TransferOutcomeData, nowMs: number): MediaPipelineError {
  const retryAfterHeader = findHeaderCaseInsensitive(transfer.responseHeadersSafe, 'retry-after');
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);

  const errorInput: {
    code?: MediaTransferRecord['errorCode'];
    message?: string;
    httpStatus?: number;
    retryAfterMs?: number;
  } = {};

  if (transfer.errorCode !== undefined) {
    errorInput.code = transfer.errorCode;
  }
  if (transfer.errorMessageSafe !== undefined) {
    errorInput.message = transfer.errorMessageSafe;
  }
  if (transfer.httpStatus !== undefined) {
    errorInput.httpStatus = transfer.httpStatus;
  }
  if (retryAfterMs !== undefined) {
    errorInput.retryAfterMs = retryAfterMs;
  }

  return normalizeError(errorInput);
}

async function applyFailureOrRetry(
  deps: ReconcilerDeps,
  job: MediaJob,
  error: MediaPipelineError,
  attemptNumber: number,
): Promise<void> {
  const { pipelineId, storage, eventBus, retryPolicy, clock, rng } = deps;
  const nowMs = clock.now();
  const delayMs = isRetryableError(error)
    ? computeRetryDelayMs(attemptNumber, retryPolicy, error.retryAfterMs, rng)
    : null;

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

async function finalizeCompletedJob(
  deps: ReconcilerDeps,
  job: MediaJob,
  transfer: TransferOutcomeData,
): Promise<'completed' | 'failed'> {
  const { pipelineId, storage, stager, eventBus, clock, verifyResponse } = deps;
  const originalWorkingUri = job.workingUri;
  let currentJob = job;

  if (verifyResponse) {
    if (currentJob.status !== 'verifying') {
      assertTransition(currentJob.status, 'verifying');
      const verifyingJob = await storage.updateJobStatus(pipelineId, {
        id: currentJob.id,
        status: 'verifying',
        updatedAt: clock.now(),
      });
      if (!verifyingJob) {
        return 'failed';
      }
      eventBus.emit('status_changed', {
        pipelineId,
        jobId: currentJob.id,
        from: currentJob.status,
        to: 'verifying',
        job: verifyingJob,
      });
      currentJob = verifyingJob;
    }

    try {
      const verifyCtx: VerifyResponseContext = {
        job: currentJob,
        httpStatus: transfer.httpStatus ?? 200,
        headers: transfer.responseHeadersSafe ?? {},
      };
      if (transfer.responseBodySafe !== undefined) {
        verifyCtx.body = transfer.responseBodySafe;
      }
      await verifyResponse(verifyCtx);
    } catch (err: unknown) {
      const normalized = normalizeError(err);
      await applyFailureOrRetry(deps, currentJob, normalized, Math.max(1, currentJob.attemptCount));
      return 'failed';
    }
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
  if (!completedJob) {
    return 'failed';
  }

  await cleanupWorkingFile(stager, originalWorkingUri, currentJob.source.uri);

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
  if (transfer.httpStatus !== undefined) {
    completedPayload.httpStatus = transfer.httpStatus;
  }
  eventBus.emit('completed', completedPayload);
  return 'completed';
}

/**
 * Runs the deterministic startup reconciliation algorithm (Spec §8.2 Cases A–E)
 * strictly scoped to `deps.pipelineId`.
 */
export async function reconcilePipeline(deps: ReconcilerDeps): Promise<ReconciliationReport> {
  const { pipelineId, storage, transport, eventBus, clock, retention, onReattach } = deps;

  const report: ReconciliationReport = {
    pipelineId,
    reconciledCompleted: 0,
    reconciledFailed: 0,
    reattachedRunning: 0,
    recoveredStale: 0,
    cancelledOrphans: 0,
    prunedJobs: 0,
  };

  const nonTerminalJobs = await storage.listJobs(pipelineId, {
    statuses: NON_TERMINAL_STATUSES,
  });

  // Defense-in-depth: strictly filter active snapshots to THIS pipelineId
  const rawActiveTransfers = await transport.getActiveTransfers(pipelineId);
  const activeTransfers = rawActiveTransfers.filter(
    (snapshot) => snapshot.pipelineId === pipelineId,
  );

  const runningByJobId = new Map<string, ActiveTransferSnapshot>();
  const terminalByJobId = new Map<string, ActiveTransferSnapshot>();
  const reattachedTaskIds = new Set<string>();

  for (const snapshot of activeTransfers) {
    if (snapshot.nativeStatus === 'running') {
      runningByJobId.set(snapshot.jobId, snapshot);
    } else {
      terminalByJobId.set(snapshot.jobId, snapshot);
    }
  }

  // Reconcile each non-terminal job
  for (const job of nonTerminalJobs) {
    if (job.status === 'uploading') {
      const liveRunning = runningByJobId.get(job.id);
      const terminalSnapshot = terminalByJobId.get(job.id);

      // Priority 1: Live terminal snapshot from transport (most recent OS outcome)
      if (terminalSnapshot?.nativeStatus === 'completed') {
        const outcome = await finalizeCompletedJob(deps, job, terminalSnapshot);
        if (outcome === 'completed') {
          report.reconciledCompleted += 1;
        } else {
          report.reconciledFailed += 1;
        }
        continue;
      }

      if (terminalSnapshot?.nativeStatus === 'failed') {
        const error = buildErrorFromTransfer(terminalSnapshot, clock.now());
        await applyFailureOrRetry(deps, job, error, Math.max(1, job.attemptCount));
        report.reconciledFailed += 1;
        continue;
      }

      // Priority 2: Live running OS transfer takes precedence over any stale storedTransfer
      if (liveRunning) {
        // Case C: uploading job whose native task is still actively running
        reattachedTaskIds.add(liveRunning.nativeTaskId);
        onReattach?.(job, liveRunning.nativeTaskId);
        report.reattachedRunning += 1;
        continue;
      }

      // Priority 3: Persisted terminal transfer row written natively while JS was dead
      const storedTransfer = await storage.getLatestTransferForJob(pipelineId, job.id);

      if (storedTransfer?.nativeStatus === 'completed') {
        // Case A: uploading job whose native transfer already completed
        const outcome = await finalizeCompletedJob(deps, job, storedTransfer);
        if (outcome === 'completed') {
          report.reconciledCompleted += 1;
        } else {
          report.reconciledFailed += 1;
        }
        continue;
      }

      if (storedTransfer?.nativeStatus === 'failed') {
        // Case B: uploading job whose native transfer already failed
        const error = buildErrorFromTransfer(storedTransfer, clock.now());
        await applyFailureOrRetry(deps, job, error, Math.max(1, job.attemptCount));
        report.reconciledFailed += 1;
        continue;
      }

      // Priority 4 (Case D): uploading job with no live native task and no terminal transfer row
      const staleError = new MediaPipelineError({
        code: 'NATIVE_TASK_NOT_FOUND',
        message: 'Native transfer task was not found during startup reconciliation',
      });
      if (storedTransfer && storedTransfer.nativeStatus === 'running') {
        await storage.upsertTransfer(pipelineId, {
          ...storedTransfer,
          nativeStatus: 'failed',
          errorCode: 'NATIVE_TASK_NOT_FOUND',
          errorMessageSafe: staleError.message,
          updatedAt: clock.now(),
        });
      }
      await applyFailureOrRetry(deps, job, staleError, Math.max(1, job.attemptCount));
      report.recoveredStale += 1;
      continue;
    }

    if (job.status === 'preparing') {
      // Case D: preparing job interrupted mid-flight before reaching ready/uploading
      const staleError = new MediaPipelineError({
        code: 'NATIVE_TASK_NOT_FOUND',
        message: 'Job was interrupted during preparation before transfer started',
      });
      await applyFailureOrRetry(deps, job, staleError, Math.max(1, job.attemptCount));
      report.recoveredStale += 1;
      continue;
    }

    if (job.status === 'verifying') {
      // Interrupted during verifyResponse: re-run verification with persisted transfer data
      const storedTransfer = await storage.getLatestTransferForJob(pipelineId, job.id);
      const terminalSnapshot = terminalByJobId.get(job.id);
      const transferData: TransferOutcomeData = storedTransfer ??
        terminalSnapshot ?? { httpStatus: 200 };
      const outcome = await finalizeCompletedJob(deps, job, transferData);
      if (outcome === 'completed') {
        report.reconciledCompleted += 1;
      } else {
        report.reconciledFailed += 1;
      }
    }
  }

  // Case E: cancel any running native task for THIS pipelineId that was not reattached
  for (const snapshot of activeTransfers) {
    if (snapshot.pipelineId !== pipelineId || snapshot.nativeStatus !== 'running') {
      continue;
    }
    if (reattachedTaskIds.has(snapshot.nativeTaskId)) {
      continue;
    }
    await transport.cancel(pipelineId, snapshot.nativeTaskId);
    report.cancelledOrphans += 1;
  }

  // Optional retention pruning (typically run during initialize())
  if (retention) {
    report.prunedJobs = await storage.prune(pipelineId, retention, clock.now());
  }

  eventBus.emit('reconciled', { pipelineId, report });
  return report;
}
