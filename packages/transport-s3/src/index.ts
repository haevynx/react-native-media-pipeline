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

export interface S3MultipartSession {
  jobId: string;
  uploadId: string;
  key: string;
  partSizeBytes: number;
  totalBytes: number;
  completedParts: S3MultipartCompletedPart[];
  updatedAt: number;
}

/**
 * Persistence contract for durable restart-resumable S3 multipart uploads.
 * Implement with SQLite, MMKV, AsyncStorage, or `createInMemoryS3MultipartSessionStore()`.
 */
export interface S3MultipartSessionStore {
  load(jobId: string): Promise<S3MultipartSession | null> | S3MultipartSession | null;
  save(session: S3MultipartSession): Promise<void> | void;
  remove(jobId: string): Promise<void> | void;
}

export function createInMemoryS3MultipartSessionStore(): S3MultipartSessionStore {
  const sessions = new Map<string, S3MultipartSession>();
  return {
    load(jobId: string): S3MultipartSession | null {
      const found = sessions.get(jobId);
      if (!found) return null;
      return {
        ...found,
        completedParts: found.completedParts.map((p) => ({ ...p })),
      };
    },
    save(session: S3MultipartSession): void {
      sessions.set(session.jobId, {
        ...session,
        completedParts: session.completedParts.map((p) => ({ ...p })),
      });
    },
    remove(jobId: string): void {
      sessions.delete(jobId);
    },
  };
}

export interface S3MultipartCoordinatorOptions {
  partSizeBytes?: number;
  /**
   * Optional persistence store for multipart sessions & completed part ETags.
   * When provided, `execute()` automatically resumes from the last persisted part
   * after network drops or app restarts without re-uploading completed parts.
   */
  sessionStore?: S3MultipartSessionStore;
  /**
   * Whether to call `abort()` when `execute()` throws.
   * Defaults to `false` when `sessionStore` is provided (preserving progress for resume)
   * and `true` when running without a `sessionStore`.
   */
  abortOnError?: boolean;
  onPartCompleted?: (ctx: {
    job: MediaJob;
    part: S3MultipartCompletedPart;
    completedCount: number;
    totalParts: number;
  }) => void;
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

export interface S3MultipartExecutionResult {
  uploadId: string;
  key: string;
  etag: string;
  parts: S3MultipartCompletedPart[];
  resumedPartsCount: number;
}

export interface S3MultipartCoordinator {
  execute(ctx: {
    job: MediaJob;
    totalBytes: number;
    signal?: AbortSignal;
  }): Promise<S3MultipartExecutionResult>;
  /** Explicitly aborts a persisted multipart session on S3 and clears it from `sessionStore`. */
  abortSession(jobId: string): Promise<void>;
}

/**
 * S3 multipart upload coordinator (>= 5 MiB part size rule).
 *
 * - Without `sessionStore`: operates as a single-run in-memory coordinator (aborts on error).
 * - With `sessionStore`: operates as a durable resumable multipart engine that persists
 *   `uploadId`, `key`, and each completed part ETag so interrupted uploads resume at the exact
 *   next missing part after network drops or app restarts.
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

  const sessionStore = options.sessionStore;
  const shouldAbortOnError = options.abortOnError ?? sessionStore === undefined;

  return {
    async execute({ job, totalBytes, signal }) {
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
        throw new MediaPipelineError({
          code: 'INVALID_SOURCE',
          message: 'totalBytes must be a positive number for S3 multipart upload',
        });
      }

      const partCount = Math.ceil(totalBytes / partSizeBytes);
      let session: S3MultipartSession | null = null;
      let resumedPartsCount = 0;

      if (sessionStore) {
        const existing = await sessionStore.load(job.id);
        if (
          existing &&
          existing.totalBytes === totalBytes &&
          existing.partSizeBytes === partSizeBytes
        ) {
          session = {
            ...existing,
            completedParts: [...existing.completedParts],
          };
          resumedPartsCount = session.completedParts.length;
        }
      }

      if (!session) {
        const initiated = await options.initiate({ job, totalBytes });
        session = {
          jobId: job.id,
          uploadId: initiated.uploadId,
          key: initiated.key,
          partSizeBytes,
          totalBytes,
          completedParts: [],
          updatedAt: Date.now(),
        };
        if (sessionStore) {
          await sessionStore.save(session);
        }
      }

      const completedByPartNumber = new Map<number, S3MultipartCompletedPart>();
      for (const part of session.completedParts) {
        completedByPartNumber.set(part.partNumber, part);
      }

      try {
        for (let i = 0; i < partCount; i += 1) {
          const partNumber = i + 1;
          if (completedByPartNumber.has(partNumber)) {
            continue;
          }
          if (signal?.aborted) {
            throw new MediaPipelineError({
              code: 'CANCELLED',
              message: 'S3 multipart upload cancelled',
            });
          }

          const offsetBytes = i * partSizeBytes;
          const lengthBytes = Math.min(partSizeBytes, totalBytes - offsetBytes);

          const signed = await options.signPart({
            job,
            uploadId: session.uploadId,
            key: session.key,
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
          const completedPart: S3MultipartCompletedPart = { partNumber, etag };
          completedByPartNumber.set(partNumber, completedPart);
          session.completedParts = Array.from(completedByPartNumber.values()).sort(
            (a, b) => a.partNumber - b.partNumber,
          );
          session.updatedAt = Date.now();

          if (sessionStore) {
            await sessionStore.save(session);
          }

          options.onPartCompleted?.({
            job,
            part: completedPart,
            completedCount: session.completedParts.length,
            totalParts: partCount,
          });
        }

        const sortedParts = Array.from(completedByPartNumber.values()).sort(
          (a, b) => a.partNumber - b.partNumber,
        );
        const completed = await options.complete({
          uploadId: session.uploadId,
          key: session.key,
          parts: sortedParts,
        });

        if (sessionStore) {
          await sessionStore.remove(job.id);
        }

        return {
          uploadId: session.uploadId,
          key: session.key,
          etag: completed.etag,
          parts: sortedParts,
          resumedPartsCount,
        };
      } catch (err) {
        if (shouldAbortOnError) {
          await options
            .abort({ uploadId: session.uploadId, key: session.key })
            .catch(() => undefined);
          if (sessionStore) {
            await sessionStore.remove(job.id);
          }
        }
        throw err;
      }
    },

    async abortSession(jobId: string): Promise<void> {
      if (!sessionStore) return;
      const existing = await sessionStore.load(jobId);
      if (!existing) return;
      await options.abort({ uploadId: existing.uploadId, key: existing.key });
      await sessionStore.remove(jobId);
    },
  };
}
