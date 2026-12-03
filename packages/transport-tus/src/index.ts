import { MediaPipelineError, redactUrl } from '@rn-media-pipeline/core';

export const TUS_RESUMABLE_VERSION = '1.0.0';
export const DEFAULT_TUS_CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;

    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

/**
 * Encodes key/value pairs according to the tus 1.0.0 `Upload-Metadata` specification:
 * `key base64(utf8(value))` separated by commas. Works in Hermes, JSC, and Node without Buffer.
 */
export function encodeTusMetadata(metadata: Record<string, string | undefined>): string {
  const encoder = new TextEncoder();
  const pairs: string[] = [];

  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined) continue;
    if (!key || /[\s,]/.test(key)) {
      throw new MediaPipelineError({
        code: 'INVALID_SOURCE',
        message: `Invalid tus metadata key "${key}": keys must not be empty or contain spaces/commas`,
      });
    }
    if (value === '') {
      pairs.push(key);
    } else {
      pairs.push(`${key} ${bytesToBase64(encoder.encode(value))}`);
    }
  }

  return pairs.join(',');
}

/**
 * Parses the non-negative integer `Upload-Offset` header from either Fetch `Headers`
 * or a plain case-insensitive record.
 */
export function parseTusOffset(
  headers: Headers | Record<string, string | undefined>,
): number | null {
  let raw: string | null | undefined;
  if (typeof (headers as Headers).get === 'function') {
    raw = (headers as Headers).get('upload-offset');
  } else {
    const record = headers as Record<string, string | undefined>;
    for (const [k, v] of Object.entries(record)) {
      if (k.toLowerCase() === 'upload-offset') {
        raw = v;
        break;
      }
    }
  }

  if (raw === null || raw === undefined || raw.trim() === '') {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

export interface TusProgressEvent {
  uploadUrl: string;
  bytesSent: number;
  totalBytes: number;
  fraction: number;
}

export interface TusCoordinatorOptions {
  /** Base tus creation endpoint URL (e.g. Supabase Storage / Cloudflare Stream / tusd). */
  endpoint: string;
  /** Chunk size in bytes for each PATCH request. Defaults to 5 MiB. */
  chunkSizeBytes?: number;
  /** Dynamic per-request header resolver (e.g. fresh Bearer token). Never persisted. */
  resolveHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetchFn?: typeof fetch;
  /** Maximum number of automatic 409 Conflict offset resync attempts per upload (default 3). */
  maxConflictResyncs?: number;
}

export interface TusCreateUploadInput {
  totalBytes: number;
  metadata?: Record<string, string | undefined>;
  signal?: AbortSignal;
}

export interface TusUploadFileInput {
  totalBytes: number;
  /** Optional previously created tus upload URL to resume via HEAD instead of creating a new upload. */
  uploadUrl?: string;
  metadata?: Record<string, string | undefined>;
  readChunk: (offset: number, length: number) => Promise<Uint8Array> | Uint8Array;
  onUploadCreated?: (uploadUrl: string) => Promise<void> | void;
  onProgress?: (event: TusProgressEvent) => void;
  signal?: AbortSignal;
}

export interface TusUploadResult {
  uploadUrl: string;
  totalBytes: number;
  chunksSent: number;
  resumedFromOffset: number;
}

export interface TusUploadCoordinator {
  createUpload(input: TusCreateUploadInput): Promise<string>;
  getOffset(uploadUrl: string, signal?: AbortSignal): Promise<number>;
  uploadFile(input: TusUploadFileInput): Promise<TusUploadResult>;
  terminateUpload(uploadUrl: string, signal?: AbortSignal): Promise<void>;
}

function classifyHttpError(status: number, context: string, url: string): MediaPipelineError {
  const safeUrl = redactUrl(url);
  if (status === 401 || status === 403) {
    return new MediaPipelineError({
      code: 'AUTHENTICATION_FAILED',
      message: `${context} failed with HTTP ${status} for ${safeUrl}`,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new MediaPipelineError({
      code: 'RATE_LIMITED',
      message: `${context} failed with HTTP ${status} for ${safeUrl}`,
      httpStatus: status,
      retryable: true,
    });
  }
  const retryable = status === 408 || status >= 500;
  return new MediaPipelineError({
    code: 'HTTP_ERROR',
    message: `${context} failed with HTTP ${status} for ${safeUrl}`,
    httpStatus: status,
    retryable,
  });
}

function resolveLocationUrl(location: string, baseEndpoint: string): string {
  try {
    return new URL(location, baseEndpoint).toString();
  } catch {
    return location;
  }
}

export function createTusUploadCoordinator(options: TusCoordinatorOptions): TusUploadCoordinator {
  const chunkSizeBytes = options.chunkSizeBytes ?? DEFAULT_TUS_CHUNK_SIZE_BYTES;
  if (!Number.isInteger(chunkSizeBytes) || chunkSizeBytes <= 0) {
    throw new MediaPipelineError({
      code: 'INVALID_SOURCE',
      message: `chunkSizeBytes must be a positive integer, received ${chunkSizeBytes}`,
    });
  }

  const maxConflictResyncs = options.maxConflictResyncs ?? 3;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;

  async function buildHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const dynamicHeaders = options.resolveHeaders ? await options.resolveHeaders() : {};
    return {
      ...dynamicHeaders,
      'Tus-Resumable': TUS_RESUMABLE_VERSION,
      ...extra,
    };
  }

  async function createUpload(input: TusCreateUploadInput): Promise<string> {
    if (!Number.isInteger(input.totalBytes) || input.totalBytes < 0) {
      throw new MediaPipelineError({
        code: 'INVALID_SOURCE',
        message: `totalBytes must be a non-negative integer, received ${input.totalBytes}`,
      });
    }

    const extra: Record<string, string> = {
      'Upload-Length': String(input.totalBytes),
    };
    if (input.metadata) {
      const encoded = encodeTusMetadata(input.metadata);
      if (encoded) {
        extra['Upload-Metadata'] = encoded;
      }
    }

    const response = await fetchImpl(options.endpoint, {
      method: 'POST',
      headers: await buildHeaders(extra),
      signal: input.signal ?? null,
    });

    if (response.status < 200 || response.status >= 300) {
      throw classifyHttpError(response.status, 'tus POST creation', options.endpoint);
    }

    const location = response.headers.get('location');
    if (!location) {
      throw new MediaPipelineError({
        code: 'HTTP_ERROR',
        message: 'tus server did not return a Location header on upload creation',
        httpStatus: response.status,
      });
    }

    return resolveLocationUrl(location, options.endpoint);
  }

  async function getOffset(uploadUrl: string, signal?: AbortSignal): Promise<number> {
    const response = await fetchImpl(uploadUrl, {
      method: 'HEAD',
      headers: await buildHeaders(),
      signal: signal ?? null,
    });

    if (response.status < 200 || response.status >= 300) {
      throw classifyHttpError(response.status, 'tus HEAD offset check', uploadUrl);
    }

    const offset = parseTusOffset(response.headers);
    if (offset === null) {
      throw new MediaPipelineError({
        code: 'HTTP_ERROR',
        message: 'tus server did not return a valid Upload-Offset header on HEAD',
        httpStatus: response.status,
      });
    }
    return offset;
  }

  async function terminateUpload(uploadUrl: string, signal?: AbortSignal): Promise<void> {
    const response = await fetchImpl(uploadUrl, {
      method: 'DELETE',
      headers: await buildHeaders(),
      signal: signal ?? null,
    });

    if (response.status === 404 || response.status === 410) {
      return;
    }
    if (response.status < 200 || response.status >= 300) {
      throw classifyHttpError(response.status, 'tus DELETE termination', uploadUrl);
    }
  }

  async function uploadFile(input: TusUploadFileInput): Promise<TusUploadResult> {
    if (!Number.isInteger(input.totalBytes) || input.totalBytes < 0) {
      throw new MediaPipelineError({
        code: 'INVALID_SOURCE',
        message: `totalBytes must be a non-negative integer, received ${input.totalBytes}`,
      });
    }

    let uploadUrl = input.uploadUrl;
    let offset = 0;

    if (uploadUrl) {
      offset = await getOffset(uploadUrl, input.signal);
    } else {
      const createInput: TusCreateUploadInput = { totalBytes: input.totalBytes };
      if (input.metadata) createInput.metadata = input.metadata;
      if (input.signal) createInput.signal = input.signal;
      uploadUrl = await createUpload(createInput);
      await input.onUploadCreated?.(uploadUrl);
    }

    const resumedFromOffset = offset;
    let chunksSent = 0;
    let conflictResyncs = 0;

    if (input.totalBytes === 0) {
      input.onProgress?.({ uploadUrl, bytesSent: 0, totalBytes: 0, fraction: 1 });
      return { uploadUrl, totalBytes: 0, chunksSent: 0, resumedFromOffset: 0 };
    }

    if (offset > 0) {
      input.onProgress?.({
        uploadUrl,
        bytesSent: offset,
        totalBytes: input.totalBytes,
        fraction: Math.min(1, offset / input.totalBytes),
      });
    }

    while (offset < input.totalBytes) {
      if (input.signal?.aborted) {
        throw new MediaPipelineError({ code: 'CANCELLED', message: 'tus upload cancelled' });
      }

      const length = Math.min(chunkSizeBytes, input.totalBytes - offset);
      const chunk = await input.readChunk(offset, length);

      const response = await fetchImpl(uploadUrl, {
        method: 'PATCH',
        headers: await buildHeaders({
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Offset': String(offset),
        }),
        body: chunk as unknown as BodyInit,
        signal: input.signal ?? null,
      });

      if (response.status === 409) {
        conflictResyncs += 1;
        if (conflictResyncs > maxConflictResyncs) {
          throw classifyHttpError(409, 'tus PATCH offset conflict', uploadUrl);
        }
        offset = await getOffset(uploadUrl, input.signal);
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        throw classifyHttpError(response.status, 'tus PATCH chunk', uploadUrl);
      }

      const nextOffset = parseTusOffset(response.headers);
      offset = nextOffset ?? offset + chunk.byteLength;
      chunksSent += 1;

      input.onProgress?.({
        uploadUrl,
        bytesSent: offset,
        totalBytes: input.totalBytes,
        fraction: Math.min(1, offset / input.totalBytes),
      });
    }

    return {
      uploadUrl,
      totalBytes: input.totalBytes,
      chunksSent,
      resumedFromOffset,
    };
  }

  return {
    createUpload,
    getOffset,
    uploadFile,
    terminateUpload,
  };
}
