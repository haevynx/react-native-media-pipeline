import {
  createHttpTestServer,
  type HttpTestServer,
  MemoryStorageAdapter,
  NodeHttpTransport,
} from '@rn-media-pipeline/testing';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { MediaPipelineError } from '../errors';
import { createCorePipeline } from '../pipeline';
import type { PipelineEvents } from '../types';

function waitForEvent<K extends keyof PipelineEvents>(
  pipeline: ReturnType<typeof createCorePipeline>,
  event: K,
  predicate: (payload: PipelineEvents[K]) => boolean,
  timeoutMs = 5_000,
): Promise<PipelineEvents[K]> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for event "${event}" after ${timeoutMs}ms`));
    }, timeoutMs);

    const unsubscribe = pipeline.on(event, (payload) => {
      if (predicate(payload)) {
        globalThis.clearTimeout(timer);
        unsubscribe();
        resolve(payload);
      }
    });
  });
}

describe('local HTTP integration suite', () => {
  let server: HttpTestServer;

  beforeEach(async () => {
    server = await createHttpTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  test('uploads binary and multipart payloads, verifies ETag via verifyResponse, handles 429 Retry-After, 500 retry, 401 non-retryable, and mid-flight cancellation', async () => {
    const binaryBytes = new TextEncoder().encode('binary-jpeg-payload-0123456789');
    const multipartBytes = new TextEncoder().encode('multipart-jpeg-payload-abcdef');
    const payloads = new Map<string, Uint8Array>([
      ['file:///media/photo-binary.jpg', binaryBytes],
      ['file:///media/photo-multipart.jpg', multipartBytes],
      ['file:///media/rate-limited.jpg', new TextEncoder().encode('rate-limited-payload')],
      ['file:///media/transient-500.jpg', new TextEncoder().encode('transient-500-payload')],
      ['file:///media/unauthorized.jpg', new TextEncoder().encode('unauthorized-payload')],
      ['file:///media/slow-cancel.jpg', new TextEncoder().encode('slow-cancel-payload')],
    ]);

    const storage = new MemoryStorageAdapter();
    const transport = new NodeHttpTransport({
      readFile: async (uri) => {
        const bytes = payloads.get(uri);
        if (!bytes) {
          throw new Error(`Missing test file: ${uri}`);
        }
        return bytes;
      },
    });

    const verifiedEtags = new Map<string, string>();
    const retryEvents: PipelineEvents['retry_scheduled'][] = [];

    const pipeline = createCorePipeline({
      pipelineId: 'http-integration',
      storage,
      transport,
      concurrency: 2,
      retry: {
        maxAttempts: 3,
        initialDelayMs: 25,
        maxDelayMs: 2_000,
        backoff: 'fixed',
      },
      resolveRequest: async (job) => {
        const baseUrl = job.destination.url ?? `${server.baseUrl}/upload/binary`;
        if (job.destination.uploadType === 'multipart') {
          return {
            url: baseUrl,
            method: 'POST',
            headers: {
              Authorization: 'Bearer integration-secret-token',
            },
            fields: {
              albumId: 'album-42',
            },
          };
        }
        return {
          url: baseUrl,
          method: job.destination.method ?? 'PUT',
          headers: {
            Authorization: 'Bearer integration-secret-token',
            'Content-Type': job.source.mimeType,
          },
        };
      },
      verifyResponse: async ({ job, httpStatus, headers }) => {
        const etag = headers.etag;
        if (httpStatus < 200 || httpStatus >= 300 || !etag) {
          throw new MediaPipelineError({
            code: 'HTTP_ERROR',
            message: `Missing ETag on status ${httpStatus}`,
            httpStatus,
            retryable: false,
          });
        }
        verifiedEtags.set(job.id, etag);
      },
    });

    pipeline.on('retry_scheduled', (ev) => {
      retryEvents.push(ev);
    });

    await pipeline.initialize();

    // 1. Binary PUT upload + ETag verification
    const binaryDone = waitForEvent(pipeline, 'completed', (e) => e.job.id === 'job-binary');
    await pipeline.enqueue({
      id: 'job-binary',
      source: {
        uri: 'file:///media/photo-binary.jpg',
        fileName: 'photo-binary.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: binaryBytes.byteLength,
      },
      destination: {
        url: `${server.baseUrl}/upload/binary`,
        method: 'PUT',
        uploadType: 'binary',
      },
    });
    const binaryResult = await binaryDone;
    expect(binaryResult.httpStatus).toBe(200);
    expect(verifiedEtags.get('job-binary')).toMatch(/^"[a-f0-9]+"$/);

    const binaryReq = server.requests.find((r) => r.path === '/upload/binary');
    expect(binaryReq?.method).toBe('PUT');
    expect(binaryReq?.headers.authorization).toBe('Bearer integration-secret-token');
    expect(new TextDecoder().decode(binaryReq?.body)).toBe('binary-jpeg-payload-0123456789');

    // Verify auth secret was never persisted in storage
    const storedTransfer = await storage.getLatestTransferForJob('http-integration', 'job-binary');
    expect(JSON.stringify(storedTransfer)).not.toContain('integration-secret-token');

    // 2. Multipart POST upload + ETag verification
    const multipartDone = waitForEvent(pipeline, 'completed', (e) => e.job.id === 'job-multipart');
    await pipeline.enqueue({
      id: 'job-multipart',
      source: {
        uri: 'file:///media/photo-multipart.jpg',
        fileName: 'photo-multipart.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: multipartBytes.byteLength,
      },
      destination: {
        url: `${server.baseUrl}/upload/multipart`,
        method: 'POST',
        uploadType: 'multipart',
        fieldName: 'media',
      },
    });
    const multipartResult = await multipartDone;
    expect(multipartResult.httpStatus).toBe(200);
    expect(verifiedEtags.get('job-multipart')).toMatch(/^"[a-f0-9]+"$/);

    const multipartReq = server.requests.find((r) => r.path === '/upload/multipart');
    expect(multipartReq?.method).toBe('POST');
    expect(multipartReq?.headers['content-type']).toContain('multipart/form-data; boundary=');
    const multipartText = new TextDecoder().decode(multipartReq?.body);
    expect(multipartText).toContain('name="albumId"');
    expect(multipartText).toContain('album-42');
    expect(multipartText).toContain('name="media"; filename="photo-multipart.jpg"');
    expect(multipartText).toContain('multipart-jpeg-payload-abcdef');

    // 3. 429 Too Many Requests with Retry-After -> retries and completes
    server.setRouteBehavior('/upload/rate-limit', [
      { status: 429, headers: { 'Retry-After': '1' }, body: 'slow down' },
      { status: 200 },
    ]);
    const rateLimitDone = waitForEvent(pipeline, 'completed', (e) => e.job.id === 'job-429', 5_000);
    await pipeline.enqueue({
      id: 'job-429',
      source: {
        uri: 'file:///media/rate-limited.jpg',
        fileName: 'rate-limited.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: `${server.baseUrl}/upload/rate-limit`,
        method: 'PUT',
        uploadType: 'binary',
      },
    });
    const rateLimitResult = await rateLimitDone;
    expect(rateLimitResult.httpStatus).toBe(200);
    const retry429 = retryEvents.find((e) => e.job.id === 'job-429');
    expect(retry429).toBeDefined();
    expect(retry429?.error.code).toBe('RATE_LIMITED');
    expect(retry429?.delayMs).toBeGreaterThanOrEqual(1_000);
    expect(verifiedEtags.get('job-429')).toMatch(/^"[a-f0-9]+"$/);

    // 4. 500 Internal Server Error -> retries and completes
    server.setRouteBehavior('/upload/flaky-500', [
      { status: 500, body: 'upstream error' },
      { status: 200 },
    ]);
    const flakyDone = waitForEvent(pipeline, 'completed', (e) => e.job.id === 'job-500');
    await pipeline.enqueue({
      id: 'job-500',
      source: {
        uri: 'file:///media/transient-500.jpg',
        fileName: 'transient-500.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: `${server.baseUrl}/upload/flaky-500`,
        method: 'PUT',
        uploadType: 'binary',
      },
    });
    const flakyResult = await flakyDone;
    expect(flakyResult.httpStatus).toBe(200);
    expect(
      retryEvents.some(
        (e) =>
          e.job.id === 'job-500' && e.error.code === 'HTTP_ERROR' && e.error.httpStatus === 500,
      ),
    ).toBe(true);
    expect(verifiedEtags.get('job-500')).toMatch(/^"[a-f0-9]+"$/);

    // 5. 401 Unauthorized -> non-retryable, fails on first attempt
    server.setRouteBehavior('/upload/unauth', [{ status: 401, body: 'invalid token' }]);
    const unauthFailed = waitForEvent(pipeline, 'failed', (e) => e.job.id === 'job-401');
    await pipeline.enqueue({
      id: 'job-401',
      source: {
        uri: 'file:///media/unauthorized.jpg',
        fileName: 'unauthorized.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: `${server.baseUrl}/upload/unauth`,
        method: 'PUT',
        uploadType: 'binary',
      },
    });
    const unauthResult = await unauthFailed;
    expect(unauthResult.error.code).toBe('AUTHENTICATION_FAILED');
    expect(unauthResult.job.attemptCount).toBe(1);
    expect(retryEvents.some((e) => e.job.id === 'job-401')).toBe(false);

    // 6. Mid-flight cancellation
    server.setRouteBehavior('/upload/slow', [{ status: 200, delayMs: 3_000 }]);
    const slowUploading = waitForEvent(
      pipeline,
      'status_changed',
      (e) => e.jobId === 'job-cancel' && e.to === 'uploading',
    );
    const slowCancelled = waitForEvent(pipeline, 'cancelled', (e) => e.job.id === 'job-cancel');
    await pipeline.enqueue({
      id: 'job-cancel',
      source: {
        uri: 'file:///media/slow-cancel.jpg',
        fileName: 'slow-cancel.jpg',
        mimeType: 'image/jpeg',
      },
      destination: {
        url: `${server.baseUrl}/upload/slow`,
        method: 'PUT',
        uploadType: 'binary',
      },
    });
    await slowUploading;
    await pipeline.cancel('job-cancel');
    const cancelResult = await slowCancelled;
    expect(cancelResult.job.status).toBe('cancelled');

    await pipeline.dispose();
  });
});
