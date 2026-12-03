import { redactErrorMessage } from './redaction';
import type { JobStatus } from './types';

export type MediaPipelineErrorCode =
  | 'NETWORK_UNAVAILABLE'
  | 'NETWORK_TIMEOUT'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'INVALID_SOURCE'
  | 'FILE_NOT_FOUND'
  | 'FILE_ACCESS_DENIED'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'AUTHENTICATION_FAILED'
  | 'CANCELLED'
  | 'PROCESSING_FAILED'
  | 'STORAGE_ERROR'
  | 'NATIVE_TASK_NOT_FOUND'
  | 'NATIVE_EXECUTION_UNAVAILABLE'
  | 'UNKNOWN';

const VALID_ERROR_CODES: ReadonlySet<string> = new Set<MediaPipelineErrorCode>([
  'NETWORK_UNAVAILABLE',
  'NETWORK_TIMEOUT',
  'RATE_LIMITED',
  'HTTP_ERROR',
  'INVALID_SOURCE',
  'FILE_NOT_FOUND',
  'FILE_ACCESS_DENIED',
  'UNSUPPORTED_MEDIA_TYPE',
  'AUTHENTICATION_FAILED',
  'CANCELLED',
  'PROCESSING_FAILED',
  'STORAGE_ERROR',
  'NATIVE_TASK_NOT_FOUND',
  'NATIVE_EXECUTION_UNAVAILABLE',
  'UNKNOWN',
]);

export interface MediaPipelineErrorOptions {
  code: MediaPipelineErrorCode;
  message: string;
  retryable?: boolean;
  httpStatus?: number;
  retryAfterMs?: number;
  cause?: unknown;
}

function classifyDefaultRetryable(code: MediaPipelineErrorCode, httpStatus?: number): boolean {
  switch (code) {
    case 'NETWORK_UNAVAILABLE':
    case 'NETWORK_TIMEOUT':
    case 'RATE_LIMITED':
    case 'NATIVE_TASK_NOT_FOUND':
      return true;
    case 'HTTP_ERROR':
      return (
        httpStatus === 408 ||
        httpStatus === 429 ||
        (httpStatus !== undefined && httpStatus >= 500 && httpStatus <= 599)
      );
    case 'INVALID_SOURCE':
    case 'FILE_NOT_FOUND':
    case 'FILE_ACCESS_DENIED':
    case 'UNSUPPORTED_MEDIA_TYPE':
    case 'AUTHENTICATION_FAILED':
    case 'CANCELLED':
    case 'PROCESSING_FAILED':
    case 'STORAGE_ERROR':
    case 'NATIVE_EXECUTION_UNAVAILABLE':
    case 'UNKNOWN':
      return false;
  }
}

export class MediaPipelineError extends Error {
  readonly code: MediaPipelineErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;

  constructor(options: MediaPipelineErrorOptions) {
    const safeMessage = redactErrorMessage(options.message);
    super(safeMessage, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'MediaPipelineError';
    this.code = options.code;
    this.retryable =
      options.retryable ?? classifyDefaultRetryable(options.code, options.httpStatus);
    if (options.httpStatus !== undefined) {
      this.httpStatus = options.httpStatus;
    }
    if (options.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

export class InvalidStateTransitionError extends Error {
  readonly from: JobStatus;
  readonly to: JobStatus;

  constructor(from: JobStatus, to: JobStatus) {
    super(`Invalid media job state transition: ${from} -> ${to}`);
    this.name = 'InvalidStateTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function isRetryableError(err: MediaPipelineError): boolean {
  return err.retryable;
}

/**
 * Parses an HTTP `Retry-After` header value (either non-negative integer seconds
 * or an HTTP-date string) into milliseconds. Returns `undefined` if missing or invalid.
 */
export function parseRetryAfterMs(
  headerValue?: string,
  nowMs: number = Date.now(),
): number | undefined {
  if (headerValue === undefined) {
    return undefined;
  }

  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
  }

  // Reject negative or fractional numeric strings before falling through to Date.parse,
  // because V8's Date.parse treats strings like "-5" as a year.
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return undefined;
  }

  const parsedTimestamp = Date.parse(trimmed);
  if (Number.isNaN(parsedTimestamp)) {
    return undefined;
  }

  return Math.max(0, parsedTimestamp - nowMs);
}

function isMediaPipelineErrorCode(value: unknown): value is MediaPipelineErrorCode {
  return typeof value === 'string' && VALID_ERROR_CODES.has(value);
}

function mapHttpStatusToCode(httpStatus: number): MediaPipelineErrorCode {
  if (httpStatus === 429) {
    return 'RATE_LIMITED';
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return 'AUTHENTICATION_FAILED';
  }
  return 'HTTP_ERROR';
}

function mapNativeErrorCode(rawCode: unknown): MediaPipelineErrorCode | undefined {
  if (typeof rawCode !== 'string') {
    return undefined;
  }
  switch (rawCode) {
    case 'ENOENT':
      return 'FILE_NOT_FOUND';
    case 'EACCES':
    case 'EPERM':
      return 'FILE_ACCESS_DENIED';
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
      return 'NETWORK_TIMEOUT';
    case 'ENETUNREACH':
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'ENOTFOUND':
    case 'EHOSTUNREACH':
      return 'NETWORK_UNAVAILABLE';
    default:
      return undefined;
  }
}

interface ErrorLikeRecord {
  code?: unknown;
  message?: unknown;
  httpStatus?: unknown;
  status?: unknown;
  retryable?: unknown;
  retryAfter?: unknown;
  retryAfterMs?: unknown;
  name?: unknown;
}

export function normalizeError(input: unknown): MediaPipelineError {
  if (input instanceof MediaPipelineError) {
    return input;
  }

  if (typeof input === 'string') {
    return new MediaPipelineError({
      code: 'UNKNOWN',
      message: input,
      cause: input,
    });
  }

  if (typeof input === 'object' && input !== null) {
    const record = input as ErrorLikeRecord;

    const rawStatus =
      typeof record.httpStatus === 'number'
        ? record.httpStatus
        : typeof record.status === 'number'
          ? record.status
          : undefined;
    const httpStatus =
      rawStatus !== undefined && Number.isFinite(rawStatus) ? rawStatus : undefined;

    let code: MediaPipelineErrorCode;
    if (isMediaPipelineErrorCode(record.code)) {
      code = record.code;
    } else if (httpStatus !== undefined) {
      code = mapHttpStatusToCode(httpStatus);
    } else if (record.name === 'AbortError') {
      code = 'CANCELLED';
    } else {
      code = mapNativeErrorCode(record.code) ?? 'UNKNOWN';
    }

    const message =
      typeof record.message === 'string' && record.message.length > 0
        ? record.message
        : httpStatus !== undefined
          ? `HTTP error ${httpStatus}`
          : 'Unknown media pipeline error';

    let retryAfterMs: number | undefined;
    if (
      typeof record.retryAfterMs === 'number' &&
      Number.isFinite(record.retryAfterMs) &&
      record.retryAfterMs >= 0
    ) {
      retryAfterMs = record.retryAfterMs;
    } else if (typeof record.retryAfter === 'string') {
      retryAfterMs = parseRetryAfterMs(record.retryAfter);
    }

    const options: MediaPipelineErrorOptions = {
      code,
      message,
      cause: input,
    };

    if (typeof record.retryable === 'boolean') {
      options.retryable = record.retryable;
    }
    if (httpStatus !== undefined) {
      options.httpStatus = httpStatus;
    }
    if (retryAfterMs !== undefined) {
      options.retryAfterMs = retryAfterMs;
    }

    return new MediaPipelineError(options);
  }

  return new MediaPipelineError({
    code: 'UNKNOWN',
    message: 'Unknown media pipeline error',
    cause: input,
  });
}
