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
import NativeMediaPipeline, {
  type NativeStorageRecoveredEvent,
  type Spec as NativeMediaPipelineSpec,
} from '../specs/NativeMediaPipeline';

export class NativeSQLiteStorage implements StorageAdapter {
  private readonly nativeModule: NativeMediaPipelineSpec;

  constructor(nativeModule: NativeMediaPipelineSpec = NativeMediaPipeline) {
    this.nativeModule = nativeModule;
  }

  async initialize(pipelineId: string, config?: StorageInitConfig): Promise<void> {
    await this.nativeModule.storeInitialize(pipelineId, JSON.stringify(config ?? {}));
  }

  async insertJobIfAbsent(pipelineId: string, job: MediaJob): Promise<InsertJobResult> {
    const raw = await this.nativeModule.storeInsertJobIfAbsent(pipelineId, JSON.stringify(job));
    return JSON.parse(raw) as InsertJobResult;
  }

  async updateJobStatus(pipelineId: string, update: JobStatusUpdate): Promise<MediaJob | null> {
    const raw = await this.nativeModule.storeUpdateJobStatus(pipelineId, JSON.stringify(update));
    return raw == null ? null : (JSON.parse(raw) as MediaJob);
  }

  async getJob(pipelineId: string, id: string): Promise<MediaJob | null> {
    const raw = await this.nativeModule.storeGetJob(pipelineId, id);
    return raw == null ? null : (JSON.parse(raw) as MediaJob);
  }

  async listJobs(pipelineId: string, filter?: ListJobsFilter): Promise<MediaJob[]> {
    const raw = await this.nativeModule.storeListJobs(pipelineId, JSON.stringify(filter ?? {}));
    return JSON.parse(raw) as MediaJob[];
  }

  async deleteJobs(pipelineId: string, ids: string[]): Promise<void> {
    await this.nativeModule.storeDeleteJobs(pipelineId, ids);
  }

  async upsertTransfer(pipelineId: string, transfer: MediaTransferRecord): Promise<void> {
    await this.nativeModule.storeUpsertTransfer(pipelineId, JSON.stringify(transfer));
  }

  async getLatestTransferForJob(
    pipelineId: string,
    jobId: string,
  ): Promise<MediaTransferRecord | null> {
    const raw = await this.nativeModule.storeGetLatestTransferForJob(pipelineId, jobId);
    return raw == null ? null : (JSON.parse(raw) as MediaTransferRecord);
  }

  async listTransfersForPipeline(pipelineId: string): Promise<MediaTransferRecord[]> {
    const raw = await this.nativeModule.storeListTransfersForPipeline(pipelineId);
    return JSON.parse(raw) as MediaTransferRecord[];
  }

  async recordAttempt(pipelineId: string, attempt: MediaAttemptRecord): Promise<void> {
    await this.nativeModule.storeRecordAttempt(pipelineId, JSON.stringify(attempt));
  }

  async listAttemptsForJob(pipelineId: string, jobId: string): Promise<MediaAttemptRecord[]> {
    const raw = await this.nativeModule.storeListAttemptsForJob(pipelineId, jobId);
    return JSON.parse(raw) as MediaAttemptRecord[];
  }

  async prune(pipelineId: string, retention: RetentionPolicy, nowMs: number): Promise<number> {
    return this.nativeModule.storePrune(pipelineId, JSON.stringify(retention), nowMs);
  }

  onStorageRecovered(
    pipelineId: string,
    listener: (event: NativeStorageRecoveredEvent) => void,
  ): () => void {
    const subscription = this.nativeModule.onStorageRecovered((event) => {
      if (event.pipelineId !== pipelineId) {
        return;
      }
      listener(event);
    });
    return () => {
      subscription.remove();
    };
  }
}
