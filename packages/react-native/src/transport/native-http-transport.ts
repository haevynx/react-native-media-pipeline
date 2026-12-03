import {
  type ActiveTransferSnapshot,
  DEFAULT_PIPELINE_ID,
  type MediaPipelineErrorCode,
  type NativeTransferStatus,
  type PlatformCapabilities,
  type TransferPlatform,
  type TransportAdapter,
  type TransportCapabilities,
  type TransportProgressEvent,
  type TransportStartResult,
  type TransportStateChangeEvent,
  type TransportUploadContext,
} from '@rn-media-pipeline/core';
import NativeMediaPipeline, {
  type NativeActiveTransfer,
  type NativeTransferRequest,
  type NativeTransferStateChangeEvent,
  type Spec as NativeMediaPipelineSpec,
} from '../specs/NativeMediaPipeline';

export interface AndroidBackgroundNotificationOptions {
  channelId?: string;
  title?: string;
  text?: string;
}

export interface BackgroundTransferOptions {
  enabled?: boolean;
  iosDiscretionary?: boolean;
  androidNotification?: AndroidBackgroundNotificationOptions;
}

export interface NativeHttpTransportOptions {
  pipelineId?: string;
  nativeModule?: NativeMediaPipelineSpec;
  background?: BackgroundTransferOptions;
}

function parseHeadersJson(headersJson: string | undefined): Record<string, string> | undefined {
  if (!headersJson) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(headersJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function mapStateChangeEvent(event: NativeTransferStateChangeEvent): TransportStateChangeEvent {
  const mapped: TransportStateChangeEvent = {
    pipelineId: event.pipelineId,
    jobId: event.jobId,
    nativeTaskId: event.nativeTaskId,
    status: event.status as NativeTransferStatus,
  };
  if (event.httpStatus !== undefined) {
    mapped.httpStatus = event.httpStatus;
  }
  const responseHeaders = parseHeadersJson(event.responseHeadersJson);
  if (responseHeaders !== undefined) {
    mapped.responseHeaders = responseHeaders;
  }
  if (event.responseBody !== undefined) {
    mapped.responseBody = event.responseBody;
  }
  if (event.errorCode !== undefined) {
    mapped.errorCode = event.errorCode as MediaPipelineErrorCode;
  }
  if (event.errorMessage !== undefined) {
    mapped.errorMessage = event.errorMessage;
  }
  return mapped;
}

function mapActiveTransfer(transfer: NativeActiveTransfer): ActiveTransferSnapshot {
  const snapshot: ActiveTransferSnapshot = {
    pipelineId: transfer.pipelineId,
    jobId: transfer.jobId,
    nativeTaskId: transfer.nativeTaskId,
    nativeStatus: transfer.nativeStatus as NativeTransferStatus,
    bytesSent: transfer.bytesSent,
    totalBytes: transfer.totalBytes,
  };
  if (transfer.httpStatus !== undefined) {
    snapshot.httpStatus = transfer.httpStatus;
  }
  const responseHeadersSafe = parseHeadersJson(transfer.responseHeadersJson);
  if (responseHeadersSafe !== undefined) {
    snapshot.responseHeadersSafe = responseHeadersSafe;
  }
  if (transfer.responseBody !== undefined) {
    snapshot.responseBodySafe = transfer.responseBody;
  }
  if (transfer.errorCode !== undefined) {
    snapshot.errorCode = transfer.errorCode as MediaPipelineErrorCode;
  }
  if (transfer.errorMessage !== undefined) {
    snapshot.errorMessageSafe = transfer.errorMessage;
  }
  return snapshot;
}

export class NativeHttpTransport implements TransportAdapter {
  readonly capabilities: TransportCapabilities = {
    supportsBackground: true,
    supportsPause: false,
    supportsMultipart: true,
  };

  private readonly pipelineId: string;
  private readonly nativeModule: NativeMediaPipelineSpec;
  private readonly backgroundOptions: BackgroundTransferOptions | undefined;

  constructor(options: NativeHttpTransportOptions = {}) {
    this.pipelineId = options.pipelineId ?? DEFAULT_PIPELINE_ID;
    this.nativeModule = options.nativeModule ?? NativeMediaPipeline;
    this.backgroundOptions = options.background;
  }

  async upload(context: TransportUploadContext): Promise<TransportStartResult> {
    const request: NativeTransferRequest = {
      jobId: context.job.id,
      fileUri: context.fileUri,
      url: context.request.url,
      method: context.request.method ?? context.job.destination.method ?? 'POST',
      uploadType: context.uploadType,
      fileName: context.job.source.fileName,
      mimeType: context.job.source.mimeType,
      captureResponse: context.captureResponse,
    };

    if (context.fieldName !== undefined) {
      request.fieldName = context.fieldName;
    }
    if (context.request.headers !== undefined) {
      request.headersJson = JSON.stringify(context.request.headers);
    }
    if (context.request.fields !== undefined) {
      request.fieldsJson = JSON.stringify(context.request.fields);
    }
    if (this.backgroundOptions?.enabled) {
      request.background = true;
      if (this.backgroundOptions.iosDiscretionary !== undefined) {
        request.iosDiscretionary = this.backgroundOptions.iosDiscretionary;
      }
      const notif = this.backgroundOptions.androidNotification;
      if (notif?.channelId !== undefined) {
        request.androidNotificationChannelId = notif.channelId;
      }
      if (notif?.title !== undefined) {
        request.androidNotificationTitle = notif.title;
      }
      if (notif?.text !== undefined) {
        request.androidNotificationText = notif.text;
      }
    }

    const result = await this.nativeModule.startTransfer(context.pipelineId, request);
    return { nativeTaskId: result.nativeTaskId };
  }

  async cancel(pipelineId: string, nativeTaskId: string): Promise<void> {
    await this.nativeModule.cancelTransfer(pipelineId, nativeTaskId);
  }

  async getActiveTransfers(pipelineId: string): Promise<ActiveTransferSnapshot[]> {
    const transfers = await this.nativeModule.getActiveTransfers(pipelineId);
    return transfers.map(mapActiveTransfer);
  }

  onProgress(listener: (event: TransportProgressEvent) => void): () => void {
    const subscription = this.nativeModule.onTransferProgress((event) => {
      if (event.pipelineId !== this.pipelineId) {
        return;
      }
      listener(event);
    });
    return () => {
      subscription.remove();
    };
  }

  onStateChange(listener: (event: TransportStateChangeEvent) => void): () => void {
    const subscription = this.nativeModule.onTransferStateChange((event) => {
      if (event.pipelineId !== this.pipelineId) {
        return;
      }
      listener(mapStateChangeEvent(event));
    });
    return () => {
      subscription.remove();
    };
  }

  async getPlatformCapabilities(): Promise<PlatformCapabilities> {
    const nativeCaps = await this.nativeModule.getCapabilities();
    return {
      platform: nativeCaps.platform as TransferPlatform,
      osVersion: nativeCaps.osVersion,
      supportsBackground: nativeCaps.supportsBackground,
      supportsPause: nativeCaps.supportsPause,
      supportsMultipart: nativeCaps.supportsMultipart,
      maxRecommendedConcurrency: nativeCaps.maxRecommendedConcurrency,
    };
  }
}
