import type {
  InsertJobResult,
  JobStatusUpdate,
  ListJobsFilter,
  MediaAttemptRecord,
  MediaJob,
  MediaTransferRecord,
  RetentionPolicy,
  StorageAdapter,
  StorageInitConfig,
} from '@rn-media-pipeline/core';

interface PipelineStore {
  jobs: Map<string, MediaJob>;
  transfers: Map<string, MediaTransferRecord>;
  attempts: Map<string, MediaAttemptRecord>;
  transferOrder: string[];
}

function cloneJob(job: MediaJob): MediaJob {
  const cloned: MediaJob = {
    id: job.id,
    pipelineId: job.pipelineId,
    status: job.status,
    priority: job.priority,
    source: { ...job.source },
    destination: { ...job.destination },
    attemptCount: job.attemptCount,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.workingUri !== undefined) {
    cloned.workingUri = job.workingUri;
  }
  if (job.preparedSizeBytes !== undefined) {
    cloned.preparedSizeBytes = job.preparedSizeBytes;
  }
  if (job.metadata !== undefined) {
    cloned.metadata = { ...job.metadata };
  }
  if (job.nextAttemptAt !== undefined) {
    cloned.nextAttemptAt = job.nextAttemptAt;
  }
  if (job.lastErrorCode !== undefined) {
    cloned.lastErrorCode = job.lastErrorCode;
  }
  if (job.lastErrorMessageSafe !== undefined) {
    cloned.lastErrorMessageSafe = job.lastErrorMessageSafe;
  }
  return cloned;
}

function cloneTransfer(transfer: MediaTransferRecord): MediaTransferRecord {
  const cloned: MediaTransferRecord = {
    id: transfer.id,
    pipelineId: transfer.pipelineId,
    jobId: transfer.jobId,
    platform: transfer.platform,
    nativeTaskId: transfer.nativeTaskId,
    nativeStatus: transfer.nativeStatus,
    bytesSent: transfer.bytesSent,
    totalBytes: transfer.totalBytes,
    createdAt: transfer.createdAt,
    updatedAt: transfer.updatedAt,
  };
  if (transfer.httpStatus !== undefined) {
    cloned.httpStatus = transfer.httpStatus;
  }
  if (transfer.responseHeadersSafe !== undefined) {
    cloned.responseHeadersSafe = { ...transfer.responseHeadersSafe };
  }
  if (transfer.responseBodySafe !== undefined) {
    cloned.responseBodySafe = transfer.responseBodySafe;
  }
  if (transfer.errorCode !== undefined) {
    cloned.errorCode = transfer.errorCode;
  }
  if (transfer.errorMessageSafe !== undefined) {
    cloned.errorMessageSafe = transfer.errorMessageSafe;
  }
  return cloned;
}

function cloneAttempt(attempt: MediaAttemptRecord): MediaAttemptRecord {
  const cloned: MediaAttemptRecord = {
    id: attempt.id,
    pipelineId: attempt.pipelineId,
    jobId: attempt.jobId,
    attemptNumber: attempt.attemptNumber,
    startedAt: attempt.startedAt,
  };
  if (attempt.finishedAt !== undefined) {
    cloned.finishedAt = attempt.finishedAt;
  }
  if (attempt.outcome !== undefined) {
    cloned.outcome = attempt.outcome;
  }
  if (attempt.errorCode !== undefined) {
    cloned.errorCode = attempt.errorCode;
  }
  if (attempt.httpStatus !== undefined) {
    cloned.httpStatus = attempt.httpStatus;
  }
  return cloned;
}

/**
 * In-memory `StorageAdapter` that mirrors SQLite constraints:
 * - Composite primary key `(pipelineId, id)` for jobs, transfers, and attempts
 * - Atomic `insertJobIfAbsent` returning `{ inserted, job }`
 * - Strict `pipelineId`-scoped queries and cascade deletion
 */
export class MemoryStorageAdapter implements StorageAdapter {
  private readonly pipelines = new Map<string, PipelineStore>();

  async initialize(pipelineId: string, _config?: StorageInitConfig): Promise<void> {
    this.ensurePipeline(pipelineId);
  }

  async insertJobIfAbsent(pipelineId: string, job: MediaJob): Promise<InsertJobResult> {
    const store = this.ensurePipeline(pipelineId);
    const existing = store.jobs.get(job.id);
    if (existing) {
      return {
        inserted: false,
        job: cloneJob(existing),
      };
    }

    const stored = cloneJob({ ...job, pipelineId });
    store.jobs.set(stored.id, stored);
    return {
      inserted: true,
      job: cloneJob(stored),
    };
  }

  async updateJobStatus(pipelineId: string, update: JobStatusUpdate): Promise<MediaJob | null> {
    const store = this.ensurePipeline(pipelineId);
    const existing = store.jobs.get(update.id);
    if (!existing) {
      return null;
    }

    const updated = cloneJob(existing);
    updated.status = update.status;
    updated.updatedAt = update.updatedAt;

    if (update.workingUri === null) {
      delete updated.workingUri;
    } else if (update.workingUri !== undefined) {
      updated.workingUri = update.workingUri;
    }

    if (update.preparedSizeBytes !== undefined) {
      updated.preparedSizeBytes = update.preparedSizeBytes;
    }

    if (update.attemptCount !== undefined) {
      updated.attemptCount = update.attemptCount;
    }

    if (update.nextAttemptAt === null) {
      delete updated.nextAttemptAt;
    } else if (update.nextAttemptAt !== undefined) {
      updated.nextAttemptAt = update.nextAttemptAt;
    }

    if (update.lastErrorCode === null) {
      delete updated.lastErrorCode;
    } else if (update.lastErrorCode !== undefined) {
      updated.lastErrorCode = update.lastErrorCode;
    }

    if (update.lastErrorMessageSafe === null) {
      delete updated.lastErrorMessageSafe;
    } else if (update.lastErrorMessageSafe !== undefined) {
      updated.lastErrorMessageSafe = update.lastErrorMessageSafe;
    }

    store.jobs.set(updated.id, updated);
    return cloneJob(updated);
  }

  async getJob(pipelineId: string, id: string): Promise<MediaJob | null> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return null;
    }
    const job = store.jobs.get(id);
    return job ? cloneJob(job) : null;
  }

  async listJobs(pipelineId: string, filter?: ListJobsFilter): Promise<MediaJob[]> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return [];
    }

    const statusFilter =
      filter?.statuses && filter.statuses.length > 0 ? new Set(filter.statuses) : undefined;

    let results = [...store.jobs.values()];
    if (statusFilter) {
      results = results.filter((job) => statusFilter.has(job.status));
    }

    results.sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      return a.id.localeCompare(b.id);
    });

    const offset = filter?.offset !== undefined ? Math.max(0, filter.offset) : 0;
    const limit = filter?.limit !== undefined ? Math.max(0, filter.limit) : undefined;
    const sliced =
      limit !== undefined ? results.slice(offset, offset + limit) : results.slice(offset);

    return sliced.map(cloneJob);
  }

  async deleteJobs(pipelineId: string, ids: string[]): Promise<void> {
    const store = this.pipelines.get(pipelineId);
    if (!store || ids.length === 0) {
      return;
    }

    const idSet = new Set(ids);
    for (const id of idSet) {
      store.jobs.delete(id);
    }

    // Cascade delete transfers and attempts for deleted jobs in this pipeline
    for (const [transferId, transfer] of store.transfers.entries()) {
      if (idSet.has(transfer.jobId)) {
        store.transfers.delete(transferId);
      }
    }
    store.transferOrder = store.transferOrder.filter((transferId) =>
      store.transfers.has(transferId),
    );

    for (const [attemptId, attempt] of store.attempts.entries()) {
      if (idSet.has(attempt.jobId)) {
        store.attempts.delete(attemptId);
      }
    }
  }

  async upsertTransfer(pipelineId: string, transfer: MediaTransferRecord): Promise<void> {
    const store = this.ensurePipeline(pipelineId);
    const stored = cloneTransfer({ ...transfer, pipelineId });
    const exists = store.transfers.has(stored.id);
    store.transfers.set(stored.id, stored);
    if (!exists) {
      store.transferOrder.push(stored.id);
    }
  }

  async getLatestTransferForJob(
    pipelineId: string,
    jobId: string,
  ): Promise<MediaTransferRecord | null> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return null;
    }

    let latest: MediaTransferRecord | undefined;
    let latestOrderIndex = -1;

    for (let i = 0; i < store.transferOrder.length; i += 1) {
      const transferId = store.transferOrder[i];
      if (!transferId) {
        continue;
      }
      const transfer = store.transfers.get(transferId);
      if (!transfer || transfer.jobId !== jobId) {
        continue;
      }

      if (
        !latest ||
        transfer.updatedAt > latest.updatedAt ||
        (transfer.updatedAt === latest.updatedAt &&
          (transfer.createdAt > latest.createdAt ||
            (transfer.createdAt === latest.createdAt && i > latestOrderIndex)))
      ) {
        latest = transfer;
        latestOrderIndex = i;
      }
    }

    return latest ? cloneTransfer(latest) : null;
  }

  async listTransfersForPipeline(pipelineId: string): Promise<MediaTransferRecord[]> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return [];
    }
    return [...store.transfers.values()].map(cloneTransfer);
  }

  async recordAttempt(pipelineId: string, attempt: MediaAttemptRecord): Promise<void> {
    const store = this.ensurePipeline(pipelineId);
    const stored = cloneAttempt({ ...attempt, pipelineId });
    store.attempts.set(stored.id, stored);
  }

  async listAttemptsForJob(pipelineId: string, jobId: string): Promise<MediaAttemptRecord[]> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return [];
    }

    return [...store.attempts.values()]
      .filter((attempt) => attempt.jobId === jobId)
      .sort((a, b) => {
        if (a.attemptNumber !== b.attemptNumber) {
          return a.attemptNumber - b.attemptNumber;
        }
        return a.startedAt - b.startedAt;
      })
      .map(cloneAttempt);
  }

  async prune(pipelineId: string, retention: RetentionPolicy, nowMs: number): Promise<number> {
    const store = this.pipelines.get(pipelineId);
    if (!store) {
      return 0;
    }

    const completedJobs = [...store.jobs.values()].filter((job) => job.status === 'completed');
    const toDelete = new Set<string>();

    const survivors: MediaJob[] = [];
    for (const job of completedJobs) {
      if (nowMs - job.updatedAt >= retention.completedTtlMs) {
        toDelete.add(job.id);
      } else {
        survivors.push(job);
      }
    }

    const maxCompleted = Math.max(0, retention.maxCompletedJobs);
    if (survivors.length > maxCompleted) {
      survivors.sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) {
          return a.updatedAt - b.updatedAt;
        }
        if (a.createdAt !== b.createdAt) {
          return a.createdAt - b.createdAt;
        }
        return a.id.localeCompare(b.id);
      });

      const excess = survivors.length - maxCompleted;
      for (let i = 0; i < excess; i += 1) {
        const victim = survivors[i];
        if (victim) {
          toDelete.add(victim.id);
        }
      }
    }

    if (toDelete.size === 0) {
      return 0;
    }

    await this.deleteJobs(pipelineId, [...toDelete]);
    return toDelete.size;
  }

  private ensurePipeline(pipelineId: string): PipelineStore {
    let store = this.pipelines.get(pipelineId);
    if (!store) {
      store = {
        jobs: new Map<string, MediaJob>(),
        transfers: new Map<string, MediaTransferRecord>(),
        attempts: new Map<string, MediaAttemptRecord>(),
        transferOrder: [],
      };
      this.pipelines.set(pipelineId, store);
    }
    return store;
  }
}
