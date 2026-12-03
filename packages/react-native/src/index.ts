import {
  type CorePipelineOptions,
  createCorePipeline,
  DEFAULT_PIPELINE_ID,
  type FileStagerAdapter,
  type MediaPipeline,
  type StorageAdapter,
  type TransportAdapter,
} from '@media-pipeline/core';
import NativeMediaPipeline, {
  type Spec as NativeMediaPipelineSpec,
} from './specs/NativeMediaPipeline';
import { NativeFileStager } from './stager/native-file-stager';
import { NativeSQLiteStorage } from './storage/native-sqlite-storage';
import {
  NativeHttpTransport,
  type NativeHttpTransportOptions,
} from './transport/native-http-transport';

export * from '@media-pipeline/core';
export type {
  NativeActiveTransfer,
  NativePlatformCapabilities,
  NativeStagedFileResult,
  NativeStartTransferResult,
  NativeStorageRecoveredEvent,
  NativeTransferProgressEvent,
  NativeTransferRequest,
  NativeTransferStateChangeEvent,
  Spec as NativeMediaPipelineSpec,
} from './specs/NativeMediaPipeline';
export { NativeFileStager, NativeHttpTransport, NativeMediaPipeline, NativeSQLiteStorage };
export type { NativeHttpTransportOptions };

export type MediaPipelineOptions = Omit<CorePipelineOptions, 'storage' | 'transport' | 'stager'> & {
  storage?: StorageAdapter;
  transport?: TransportAdapter;
  stager?: FileStagerAdapter;
  nativeModule?: NativeMediaPipelineSpec;
};

export function createMediaPipeline(options: MediaPipelineOptions = {}): MediaPipeline {
  const {
    pipelineId = DEFAULT_PIPELINE_ID,
    nativeModule = NativeMediaPipeline,
    storage,
    transport,
    stager,
    ...rest
  } = options;

  const resolvedStorage = storage ?? new NativeSQLiteStorage(nativeModule);
  const resolvedTransport = transport ?? new NativeHttpTransport({ pipelineId, nativeModule });
  const resolvedStager = stager ?? new NativeFileStager(nativeModule);

  return createCorePipeline({
    ...rest,
    pipelineId,
    storage: resolvedStorage,
    transport: resolvedTransport,
    stager: resolvedStager,
  });
}
