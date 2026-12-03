import {
  MediaPipelineError,
  type MediaJob,
  type ResolvedUploadRequest,
  type ResolveRequestFn,
  type VerifyResponseContext,
} from '@rn-media-pipeline/core';

/** Minimum S3 non-final multipart chunk size (5 MiB). */
export const MIN_S3_PART_SIZE_BYTES = 5 * 1024 * 1024;

export type S3PresignedUpload =
  | {
      mode: 'put';
      url: string;
      headers?: Record<string, string>;
    }
  | {
      mode: 'post';
      url: string;
      fields: Record<string, string>;
      headers?: Record<string, string>;
    };

export interface S3PresignedResolverOptions {
  /**
   * Calls your backend endpoint to mint a short-lived presigned PUT or POST URL.
   * Never embed AWS secret access keys inside mobile applications.
   */
  getPresignedUpload: (job: MediaJob) => Promise<S3PresignedUpload>;
}

export function createS3PresignedResolver(options: S3PresignedResolverOptions): ResolveRequestFn {
  return async (job: MediaJob): Promise<ResolvedUploadRequest> => {
    const signed = await options.getPresignedUpload(job);
    if (signed.mode === 'put') {
      const headers: Record<string, string> = {
        'Content-Type': job.source.mimeType,
        ...signed.headers,
      };
      return {
        url: signed.url,
        method: 'PUT',
        headers,
      };
    }

    const req: ResolvedUploadRequest = {
      url: signed.url,
      method: 'POST',
      fields: { ...signed.fields },
    };
    if (signed.headers !== undefined) {
      req.headers = { ...signed.headers };
    }
    return req;
  };
}

function findEtagHeader(headers: Record<string, string>): string | undefined {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'etag' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

/**
 * Verifies an S3-compatible upload response: requires a 2xx HTTP status and a non-empty ETag header.
 */
export async function verifyS3Response(ctx: VerifyResponseContext): Promise<void> {
  if (ctx.httpStatus < 200 || ctx.httpStatus >= 300) {
    throw new MediaPipelineError({
      code: 'HTTP_ERROR',
      message: `S3 upload failed with HTTP ${ctx.httpStatus}`,
      httpStatus: ctx.httpStatus,
      retryable: ctx.httpStatus >= 500 || ctx.httpStatus === 429,
    });
  }
  if (!findEtagHeader(ctx.headers)) {
    throw new MediaPipelineError({
      code: 'HTTP_ERROR',
      message: 'S3 upload response missing ETag header',
      httpStatus: ctx.httpStatus,
      retryable: true,
    });
  }
}

export interface S3MultipartCompletedPart {
  partNumber: number;
  etag: string;
}

export interface S3MultipartCoordinatorOptions {
  partSizeBytes?: number;
  initiate: (ctx: {
    job: MediaJob;
    totalBytes: number;
  }) => Promise<{ uploadId: string; key: string }>;
  signPart: (ctx: {
    job: MediaJob;
    uploadId: string;
    key: string;
    partNumber: number;
    offsetBytes: number;
    lengthBytes: number;
  }) => Promise<{ url: string; headers?: Record<string, string> }>;
  uploadPart: (ctx: {
    job: MediaJob;
    url: string;
    headers?: Record<string, string>;
    partNumber: number;
    offsetBytes: number;
    lengthBytes: number;
    signal?: AbortSignal;
  }) => Promise<{ etag: string }>;
  complete: (ctx: {
    uploadId: string;
    key: string;
    parts: S3MultipartCompletedPart[];
  }) => Promise<{ etag: string }>;
  abort: (ctx: { uploadId: string; key: string }) => Promise<void>;
}

export interface S3MultipartCoordinator {
  execute(ctx: {
    job: MediaJob;
    totalBytes: number;
    signal?: AbortSignal;
  }): Promise<{ uploadId: string; key: string; etag: string; parts: S3MultipartCompletedPart[] }>;
}

export function createS3MultipartCoordinator(
  options: S3MultipartCoordinatorOptions,
): S3MultipartCoordinator {
  const partSizeBytes = options.partSizeBytes ?? MIN_S3_PART_SIZE_BYTES;
  if (!Number.isFinite(partSizeBytes) || partSizeBytes < MIN_S3_PART_SIZE_BYTES) {
    throw new RangeError(
      `partSizeBytes must be >= ${MIN_S3_PART_SIZE_BYTES} (5 MiB S3 minimum), received ${partSizeBytes}`,
    );
  }

  return {
    async execute({ job, totalBytes, signal }) {
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
        throw new MediaPipelineError({
          code: 'INVALID_SOURCE',
          message: 'totalBytes must be a positive number for S3 multipart upload',
        });
      }

      const { uploadId, key } = await options.initiate({ job, totalBytes });
      const parts: S3MultipartCompletedPart[] = [];

      try {
        const partCount = Math.ceil(totalBytes / partSizeBytes);
        for (let i = 0; i < partCount; i += 1) {
          if (signal?.aborted) {
            throw new MediaPipelineError({
              code: 'CANCELLED',
              message: 'S3 multipart upload cancelled',
            });
          }
          const partNumber = i + 1;
          const offsetBytes = i * partSizeBytes;
          const lengthBytes = Math.min(partSizeBytes, totalBytes - offsetBytes);

          const signed = await options.signPart({
            job,
            uploadId,
            key,
            partNumber,
            offsetBytes,
            lengthBytes,
          });
          const uploadInput: Parameters<S3MultipartCoordinatorOptions['uploadPart']>[0] = {
            job,
            url: signed.url,
            partNumber,
            offsetBytes,
            lengthBytes,
          };
          if (signed.headers !== undefined) {
            uploadInput.headers = signed.headers;
          }
          if (signal !== undefined) {
            uploadInput.signal = signal;
          }
          const { etag } = await options.uploadPart(uploadInput);
          parts.push({ partNumber, etag });
        }

        const completed = await options.complete({ uploadId, key, parts });
        return { uploadId, key, etag: completed.etag, parts };
      } catch (err) {
        await options.abort({ uploadId, key }).catch(() => undefined);
        throw err;
      }
    },
  };
}
