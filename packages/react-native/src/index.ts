import {
  type CorePipelineOptions,
  createCorePipeline,
  DEFAULT_PIPELINE_ID,
  type FileStagerAdapter,
  type MediaPipeline,
  type StorageAdapter,
  type TransportAdapter,
} from '@rn-media-pipeline/core';
import NativeMediaPipeline, {
  type Spec as NativeMediaPipelineSpec,
} from './specs/NativeMediaPipeline';
import { NativeFileStager } from './stager/native-file-stager';
import { NativeSQLiteStorage } from './storage/native-sqlite-storage';
import {
  type AndroidBackgroundNotificationOptions,
  type BackgroundTransferOptions,
  NativeHttpTransport,
  type NativeHttpTransportOptions,
} from './transport/native-http-transport';

export * from '@rn-media-pipeline/core';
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
export {
  createPipelineQueueStore,
  type JobProgressInfo,
  type PipelineQueueSnapshot,
  type PipelineQueueStore,
  type UsePipelineQueueResult,
  type UseUploadJobResult,
  usePipelineQueue,
  useUploadJob,
} from './hooks';
export type {
  AndroidBackgroundNotificationOptions,
  BackgroundTransferOptions,
  NativeHttpTransportOptions,
};

export type MediaPipelineOptions = Omit<CorePipelineOptions, 'storage' | 'transport' | 'stager'> & {
  storage?: StorageAdapter;
  transport?: TransportAdapter;
  stager?: FileStagerAdapter;
  nativeModule?: NativeMediaPipelineSpec;
  background?: BackgroundTransferOptions;
};

export function createMediaPipeline(options: MediaPipelineOptions = {}): MediaPipeline {
  const {
    pipelineId = DEFAULT_PIPELINE_ID,
    nativeModule = NativeMediaPipeline,
    storage,
    transport,
    stager,
    background,
    ...rest
  } = options;

  const resolvedStorage = storage ?? new NativeSQLiteStorage(nativeModule);
  const transportOpts: NativeHttpTransportOptions = { pipelineId, nativeModule };
  if (background !== undefined) {
    transportOpts.background = background;
  }
  const resolvedTransport = transport ?? new NativeHttpTransport(transportOpts);
  const resolvedStager = stager ?? new NativeFileStager(nativeModule);

  return createCorePipeline({
    ...rest,
    pipelineId,
    storage: resolvedStorage,
    transport: resolvedTransport,
    stager: resolvedStager,
  });
}
