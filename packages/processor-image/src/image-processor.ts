import {
  MediaPipelineError,
  type MediaPipelineErrorCode,
  type ProcessorAdapter,
  type ProcessorContext,
  type ProcessorResult,
} from '@rn-media-pipeline/core';
import type {
  NativeProcessImageRequest,
  Spec as NativeImageProcessorSpec,
} from './specs/NativeMediaPipelineImageProcessor';
import {
  DEFAULT_ALLOWED_IMAGE_MIME_TYPES,
  DEFAULT_EXIF_POLICY,
  DEFAULT_IMAGE_FORMAT,
  DEFAULT_IMAGE_QUALITY,
  type ImageOutputFormat,
  type ImageProcessorOptions,
} from './types';

const KNOWN_PASSTHROUGH_ERROR_CODES = new Set<MediaPipelineErrorCode>([
  'INVALID_SOURCE',
  'FILE_NOT_FOUND',
  'FILE_ACCESS_DENIED',
  'UNSUPPORTED_MEDIA_TYPE',
  'PROCESSING_FAILED',
  'STORAGE_ERROR',
  'CANCELLED',
]);

function extensionForFormat(format: ImageOutputFormat, sourceFileName: string): string {
  switch (format) {
    case 'jpeg':
      return 'jpg';
    case 'png':
      return 'png';
    case 'webp':
      return 'webp';
    case 'original': {
      const dotIndex = sourceFileName.lastIndexOf('.');
      if (dotIndex > 0 && dotIndex < sourceFileName.length - 1) {
        const ext = sourceFileName.slice(dotIndex + 1).toLowerCase();
        if (/^[a-z0-9]{2,5}$/.test(ext)) {
          return ext;
        }
      }
      return 'jpg';
    }
  }
}

function sanitizeJobIdForFileName(jobId: string): string {
  const cleaned = jobId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned : 'image';
}

function validateOptions(options: ImageProcessorOptions): void {
  if (
    options.quality !== undefined &&
    (!Number.isFinite(options.quality) || options.quality <= 0 || options.quality > 1)
  ) {
    throw new RangeError(`quality must be in (0, 1], received ${options.quality}`);
  }
  if (
    options.maxWidth !== undefined &&
    (!Number.isFinite(options.maxWidth) || options.maxWidth < 1)
  ) {
    throw new RangeError(`maxWidth must be a finite number >= 1, received ${options.maxWidth}`);
  }
  if (
    options.maxHeight !== undefined &&
    (!Number.isFinite(options.maxHeight) || options.maxHeight < 1)
  ) {
    throw new RangeError(`maxHeight must be a finite number >= 1, received ${options.maxHeight}`);
  }
  if (
    options.maxInputBytes !== undefined &&
    (!Number.isFinite(options.maxInputBytes) || options.maxInputBytes < 1)
  ) {
    throw new RangeError(
      `maxInputBytes must be a finite number >= 1, received ${options.maxInputBytes}`,
    );
  }
}

function mapNativeImageError(err: unknown): MediaPipelineError {
  if (err instanceof MediaPipelineError) {
    return err;
  }
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
      ? err.code
      : undefined;
  const message = err instanceof Error ? err.message : 'Image processing failed';

  if (code && KNOWN_PASSTHROUGH_ERROR_CODES.has(code as MediaPipelineErrorCode)) {
    return new MediaPipelineError({
      code: code as MediaPipelineErrorCode,
      message,
      cause: err,
    });
  }

  return new MediaPipelineError({
    code: 'PROCESSING_FAILED',
    message,
    cause: err,
  });
}

let cachedDefaultNativeModule: NativeImageProcessorSpec | undefined;

async function resolveDefaultNativeModule(): Promise<NativeImageProcessorSpec> {
  if (cachedDefaultNativeModule) {
    return cachedDefaultNativeModule;
  }
  const mod = await import('./specs/NativeMediaPipelineImageProcessor');
  cachedDefaultNativeModule = mod.default;
  return cachedDefaultNativeModule;
}

export function createImageProcessor(
  options: ImageProcessorOptions = {},
  nativeModule?: NativeImageProcessorSpec,
): ProcessorAdapter {
  validateOptions(options);

  const format = options.format ?? DEFAULT_IMAGE_FORMAT;
  const quality = options.quality ?? DEFAULT_IMAGE_QUALITY;
  const exifPolicy = options.exifPolicy ?? DEFAULT_EXIF_POLICY;
  const allowedMimeTypes = [...(options.allowedMimeTypes ?? DEFAULT_ALLOWED_IMAGE_MIME_TYPES)];

  return {
    name: 'image',

    async process(context: ProcessorContext): Promise<ProcessorResult> {
      if (context.signal.aborted) {
        throw new MediaPipelineError({
          code: 'CANCELLED',
          message: 'Image processing cancelled before start',
        });
      }

      const native = nativeModule ?? (await resolveDefaultNativeModule());
      const ext = extensionForFormat(format, context.job.source.fileName);
      const outputFileName = `${sanitizeJobIdForFileName(context.job.id)}-processed.${ext}`;

      const request: NativeProcessImageRequest = {
        pipelineId: context.pipelineId,
        jobId: context.job.id,
        inputUri: context.inputUri,
        outputFileName,
        format,
        quality,
        exifPolicy,
        allowedMimeTypes,
      };
      if (options.maxWidth !== undefined) {
        request.maxWidth = Math.floor(options.maxWidth);
      }
      if (options.maxHeight !== undefined) {
        request.maxHeight = Math.floor(options.maxHeight);
      }
      if (options.maxInputBytes !== undefined) {
        request.maxInputBytes = Math.floor(options.maxInputBytes);
      }

      const onAbort = () => {
        void native.cancelProcessing(context.pipelineId, context.job.id).catch(() => undefined);
      };
      context.signal.addEventListener('abort', onAbort, { once: true });

      try {
        const result = await native.processImage(request);
        if (context.signal.aborted) {
          throw new MediaPipelineError({
            code: 'CANCELLED',
            message: 'Image processing cancelled',
          });
        }
        return {
          workingUri: result.workingUri,
          mimeType: result.mimeType,
          fileName: result.fileName,
          sizeBytes: result.sizeBytes,
          metadataModified: result.metadataModified,
        };
      } catch (err: unknown) {
        if (context.signal.aborted) {
          throw new MediaPipelineError({
            code: 'CANCELLED',
            message: 'Image processing cancelled',
            cause: err,
          });
        }
        throw mapNativeImageError(err);
      } finally {
        context.signal.removeEventListener('abort', onAbort);
      }
    },
  };
}
