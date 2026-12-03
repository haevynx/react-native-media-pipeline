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

function findHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

export interface S3ResponseVerifierOptions {
  /**
   * Require a non-empty `ETag` response header (default: `true`).
   * Set to `false` when uploading to S3-compatible providers or CORS configurations
   * that do not expose `ETag` to clients.
   */
  requireEtag?: boolean;
  /**
   * Optional expected base64 SHA-256 checksum to compare against the provider's
   * `x-amz-checksum-sha256` response header for cryptographic integrity verification.
   */
  expectedChecksumSha256?:
    | string
    | ((ctx: VerifyResponseContext) => string | undefined | Promise<string | undefined>);
  /** Optional custom backend-specific response validation hook. */
  customVerify?: (ctx: VerifyResponseContext) => void | Promise<void>;
}

/**
 * Creates a configurable S3-compatible HTTP response validator.
 *
 * Note: Checking HTTP 2xx + `ETag` validates the HTTP response itself, not full-file
 * cryptographic integrity (multipart or KMS-encrypted ETags are not plain MD5 digests).
 * Pass `expectedChecksumSha256` or `customVerify` when end-to-end integrity checks are required.
 */
export function createS3ResponseVerifier(
  options: S3ResponseVerifierOptions = {},
): (ctx: VerifyResponseContext) => Promise<void> {
  const requireEtag = options.requireEtag ?? true;

  return async (ctx: VerifyResponseContext): Promise<void> => {
    if (ctx.httpStatus < 200 || ctx.httpStatus >= 300) {
      throw new MediaPipelineError({
        code: 'HTTP_ERROR',
        message: `S3 upload failed with HTTP ${ctx.httpStatus}`,
        httpStatus: ctx.httpStatus,
        retryable: ctx.httpStatus >= 500 || ctx.httpStatus === 429,
      });
    }

    if (requireEtag && !findHeader(ctx.headers, 'etag')) {
      throw new MediaPipelineError({
        code: 'HTTP_ERROR',
        message: 'S3 upload response missing ETag header',
        httpStatus: ctx.httpStatus,
        retryable: true,
      });
    }

    if (options.expectedChecksumSha256 !== undefined) {
      const expected =
        typeof options.expectedChecksumSha256 === 'function'
          ? await options.expectedChecksumSha256(ctx)
          : options.expectedChecksumSha256;
      if (expected) {
        const actual = findHeader(ctx.headers, 'x-amz-checksum-sha256');
        if (!actual) {
          throw new MediaPipelineError({
            code: 'HTTP_ERROR',
            message: 'S3 upload response missing x-amz-checksum-sha256 header',
            httpStatus: ctx.httpStatus,
            retryable: true,
          });
        }
        if (actual !== expected.trim()) {
          throw new MediaPipelineError({
            code: 'HTTP_ERROR',
            message: 'S3 upload SHA-256 checksum mismatch',
            httpStatus: ctx.httpStatus,
            retryable: true,
          });
        }
      }
    }

    if (options.customVerify) {
      await options.customVerify(ctx);
    }
  };
}

/**
 * Default S3-compatible HTTP response validator (requires HTTP 2xx and a non-empty `ETag` header).
 *
 * This performs basic HTTP response validation — not full-file checksum verification.
 * Use `createS3ResponseVerifier({ requireEtag, expectedChecksumSha256, customVerify })`
 * when CORS hides `ETag` or when you need SHA-256 integrity checks.
 */
export const verifyS3Response = createS3ResponseVerifier({ requireEtag: true });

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

/**
 * Single-run in-memory S3 multipart upload coordinator (initiates session, uploads >= 5 MiB
 * parts sequentially, completes, or aborts on error).
 *
 * Note: Part ETags are held in memory for the current execution and are NOT yet persisted to
 * SQLite across app restarts. Durable restart-resumable S3 multipart is planned for v0.6;
 * for restart-resumable chunked uploads today, use `@rn-media-pipeline/transport-tus`.
 */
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
