import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface NativePlatformCapabilities {
  platform: string;
  osVersion: string;
  supportsBackground: boolean;
  supportsPause: boolean;
  supportsMultipart: boolean;
  maxRecommendedConcurrency: number;
}

export interface NativeStagedFileResult {
  workingUri: string;
  sizeBytes: number;
}

export interface NativeTransferRequest {
  jobId: string;
  fileUri: string;
  url: string;
  method: string;
  uploadType: string;
  fieldName?: string;
  fileName: string;
  mimeType: string;
  headersJson?: string;
  fieldsJson?: string;
  captureResponse: boolean;
  background?: boolean;
  iosDiscretionary?: boolean;
  androidNotificationChannelId?: string;
  androidNotificationTitle?: string;
  androidNotificationText?: string;
}

export interface NativeStartTransferResult {
  nativeTaskId: string;
}

export interface NativeActiveTransfer {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  nativeStatus: string;
  bytesSent: number;
  totalBytes: number;
  httpStatus?: number;
  responseHeadersJson?: string;
  responseBody?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface NativeTransferProgressEvent {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  bytesSent: number;
  totalBytes: number;
}

export interface NativeTransferStateChangeEvent {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  status: string;
  httpStatus?: number;
  responseHeadersJson?: string;
  responseBody?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface NativeStorageRecoveredEvent {
  pipelineId: string;
  reason: string;
  backupPath?: string;
}

export interface Spec extends TurboModule {
  getCapabilities(): Promise<NativePlatformCapabilities>;

  stageSourceFile(
    pipelineId: string,
    jobId: string,
    sourceUri: string,
  ): Promise<NativeStagedFileResult>;
  deleteWorkingFile(workingUri: string): Promise<void>;

  storeInitialize(pipelineId: string, configJson: string): Promise<void>;
  storeInsertJobIfAbsent(pipelineId: string, jobJson: string): Promise<string>;
  storeUpdateJobStatus(pipelineId: string, updateJson: string): Promise<string | null>;
  storeGetJob(pipelineId: string, id: string): Promise<string | null>;
  storeListJobs(pipelineId: string, filterJson: string): Promise<string>;
  storeDeleteJobs(pipelineId: string, ids: ReadonlyArray<string>): Promise<void>;
  storeUpsertTransfer(pipelineId: string, transferJson: string): Promise<void>;
  storeGetLatestTransferForJob(pipelineId: string, jobId: string): Promise<string | null>;
  storeListTransfersForPipeline(pipelineId: string): Promise<string>;
  storeRecordAttempt(pipelineId: string, attemptJson: string): Promise<void>;
  storeListAttemptsForJob(pipelineId: string, jobId: string): Promise<string>;
  storePrune(pipelineId: string, retentionJson: string, nowMs: number): Promise<number>;

  startTransfer(
    pipelineId: string,
    request: NativeTransferRequest,
  ): Promise<NativeStartTransferResult>;
  cancelTransfer(pipelineId: string, nativeTaskId: string): Promise<void>;
  getActiveTransfers(pipelineId: string): Promise<ReadonlyArray<NativeActiveTransfer>>;

  readonly onTransferProgress: CodegenTypes.EventEmitter<NativeTransferProgressEvent>;
  readonly onTransferStateChange: CodegenTypes.EventEmitter<NativeTransferStateChangeEvent>;
  readonly onStorageRecovered: CodegenTypes.EventEmitter<NativeStorageRecoveredEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('MediaPipeline');
