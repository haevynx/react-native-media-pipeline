import { MediaPipelineError, type MediaJob } from '@rn-media-pipeline/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createInMemoryS3MultipartSessionStore,
  createS3MultipartCoordinator,
  createS3PresignedResolver,
  createS3ResponseVerifier,
  MIN_S3_PART_SIZE_BYTES,
  verifyS3Response,
} from '../index';

function makeJob(id = 'job-s3-1'): MediaJob {
  return {
    id,
    pipelineId: 'default',
    status: 'uploading',
    priority: 0,
    source: {
      uri: 'file:///docs/photo.jpg',
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 12 * 1024 * 1024,
    },
    destination: { uploadType: 'binary' },
    attemptCount: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
  };
}

describe('@rn-media-pipeline/transport-s3', () => {
  it('createS3PresignedResolver resolves presigned PUT and POST requests without embedding secrets', async () => {
    const putResolver = createS3PresignedResolver({
      getPresignedUpload: async (job) => ({
        mode: 'put',
        url: `https://bucket.s3.amazonaws.com/${job.id}?X-Amz-Signature=ephemeral`,
        headers: { 'x-amz-acl': 'private' },
      }),
    });

    const putReq = await putResolver(makeJob('j-put'));
    expect(putReq.method).toBe('PUT');
    expect(putReq.url).toContain('X-Amz-Signature=ephemeral');
    expect(putReq.headers?.['Content-Type']).toBe('image/jpeg');
    expect(putReq.headers?.['x-amz-acl']).toBe('private');

    const postResolver = createS3PresignedResolver({
      getPresignedUpload: async (job) => ({
        mode: 'post',
        url: 'https://bucket.s3.amazonaws.com/',
        fields: { key: `uploads/${job.id}.jpg`, policy: 'base64-policy', 'X-Amz-Signature': 'sig' },
      }),
    });

    const postReq = await postResolver(makeJob('j-post'));
    expect(postReq.method).toBe('POST');
    expect(postReq.fields?.key).toBe('uploads/j-post.jpg');
    expect(postReq.fields?.policy).toBe('base64-policy');
  });

  it('verifyS3Response validates 2xx status and ETag header', async () => {
    await expect(
      verifyS3Response({
        job: makeJob(),
        httpStatus: 200,
        headers: { ETag: '"abc123"' },
      }),
    ).resolves.toBeUndefined();

    await expect(
      verifyS3Response({
        job: makeJob(),
        httpStatus: 200,
        headers: {},
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaPipelineError && err.code === 'HTTP_ERROR',
    );
  });

  it('createS3MultipartCoordinator enforces >= 5 MB part size, uploads parts, completes, and aborts on failure', async () => {
    expect(() =>
      createS3MultipartCoordinator({
        partSizeBytes: MIN_S3_PART_SIZE_BYTES - 1,
        initiate: vi.fn(),
        signPart: vi.fn(),
        uploadPart: vi.fn(),
        complete: vi.fn(),
        abort: vi.fn(),
      }),
    ).toThrow(RangeError);

    const abort = vi.fn().mockResolvedValue(undefined);
    const complete = vi.fn().mockResolvedValue({ etag: '"final-mp-etag"' });
    const uploadPart = vi
      .fn()
      .mockResolvedValueOnce({ etag: '"etag-1"' })
      .mockResolvedValueOnce({ etag: '"etag-2"' })
      .mockResolvedValueOnce({ etag: '"etag-3"' });

    const coordinator = createS3MultipartCoordinator({
      partSizeBytes: MIN_S3_PART_SIZE_BYTES,
      initiate: vi.fn().mockResolvedValue({ uploadId: 'up-1', key: 'uploads/photo.jpg' }),
      signPart: vi.fn().mockImplementation(async ({ partNumber }) => ({
        url: `https://bucket.s3.amazonaws.com/uploads/photo.jpg?partNumber=${partNumber}&uploadId=up-1`,
      })),
      uploadPart,
      complete,
      abort,
    });

    const res = await coordinator.execute({
      job: makeJob(),
      totalBytes: 12 * 1024 * 1024, // 3 parts: 5MB, 5MB, 2MB
    });

    expect(uploadPart).toHaveBeenCalledTimes(3);
    expect(complete).toHaveBeenCalledWith({
      uploadId: 'up-1',
      key: 'uploads/photo.jpg',
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ],
    });
    expect(res.etag).toBe('"final-mp-etag"');
    expect(abort).not.toHaveBeenCalled();

    // Verify abort is called on mid-upload failure
    const failingCoordinator = createS3MultipartCoordinator({
      partSizeBytes: MIN_S3_PART_SIZE_BYTES,
      initiate: vi.fn().mockResolvedValue({ uploadId: 'up-fail', key: 'uploads/fail.jpg' }),
      signPart: vi.fn().mockResolvedValue({ url: 'https://bucket.s3.amazonaws.com/fail' }),
      uploadPart: vi.fn().mockRejectedValue(new Error('part 1 network drop')),
      complete: vi.fn(),
      abort,
    });

    await expect(
      failingCoordinator.execute({ job: makeJob('j-fail'), totalBytes: 6 * 1024 * 1024 }),
    ).rejects.toThrow('part 1 network drop');
    expect(abort).toHaveBeenCalledWith({ uploadId: 'up-fail', key: 'uploads/fail.jpg' });
  });

  it('supports configurable response verification (CORS requireEtag: false, SHA-256 checksum, customVerify)', async () => {
    const job = makeJob('j-verify');

    // CORS setup where ETag is not exposed
    const corsVerifier = createS3ResponseVerifier({ requireEtag: false });
    await expect(corsVerifier({ job, httpStatus: 200, headers: {} })).resolves.toBeUndefined();

    // SHA-256 checksum validation
    const checksumVerifier = createS3ResponseVerifier({
      requireEtag: false,
      expectedChecksumSha256: 'abc123==',
    });
    await expect(
      checksumVerifier({
        job,
        httpStatus: 200,
        headers: { 'x-amz-checksum-sha256': 'abc123==' },
      }),
    ).resolves.toBeUndefined();
    await expect(
      checksumVerifier({
        job,
        httpStatus: 200,
        headers: { 'x-amz-checksum-sha256': 'wrong==' },
      }),
    ).rejects.toThrow(/checksum mismatch/i);

    // Custom backend verifier
    const customVerify = vi.fn();
    const customVerifier = createS3ResponseVerifier({ requireEtag: false, customVerify });
    await customVerifier({ job, httpStatus: 201, headers: {} });
    expect(customVerify).toHaveBeenCalledTimes(1);
  });

  it('persists completed parts via sessionStore and resumes after simulated crash without re-uploading', async () => {
    const sessionStore = createInMemoryS3MultipartSessionStore();
    const totalBytes = 20 * 1024 * 1024; // 4 parts of 5 MiB
    const job = makeJob('j-durable');
    let failOnPart3 = true;

    const initiate = vi.fn().mockResolvedValue({ uploadId: 'up-durable', key: 'uploads/big.mp4' });
    const signPart = vi.fn().mockImplementation(async ({ partNumber }) => ({
      url: `https://bucket.s3.amazonaws.com/uploads/big.mp4?partNumber=${partNumber}`,
    }));
    const uploadPart = vi.fn().mockImplementation(async ({ partNumber }) => {
      if (partNumber === 3 && failOnPart3) {
        failOnPart3 = false;
        throw new Error('simulated app kill on part 3');
      }
      return { etag: `"etag-${partNumber}"` };
    });
    const complete = vi.fn().mockResolvedValue({ etag: '"final-durable-etag"' });
    const abort = vi.fn().mockResolvedValue(undefined);

    const coordinator = createS3MultipartCoordinator({
      partSizeBytes: MIN_S3_PART_SIZE_BYTES,
      sessionStore,
      initiate,
      signPart,
      uploadPart,
      complete,
      abort,
    });

    // Run 1: uploads parts 1 & 2, fails on part 3 -> session preserved, abort NOT called
    await expect(coordinator.execute({ job, totalBytes })).rejects.toThrow(
      'simulated app kill on part 3',
    );
    expect(initiate).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();
    expect((await sessionStore.load(job.id))?.completedParts).toHaveLength(2);

    // Run 2 (after restart): skips initiate & parts 1-2, uploads only parts 3 & 4, completes & clears session
    const resumed = await coordinator.execute({ job, totalBytes });
    expect(initiate).toHaveBeenCalledTimes(1);
    expect(uploadPart).toHaveBeenCalledTimes(5); // part 1, 2, 3(fail), 3(ok), 4(ok)
    expect(resumed.resumedPartsCount).toBe(2);
    expect(resumed.etag).toBe('"final-durable-etag"');
    expect(complete).toHaveBeenCalledWith({
      uploadId: 'up-durable',
      key: 'uploads/big.mp4',
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
        { partNumber: 4, etag: '"etag-4"' },
      ],
    });
    expect(await sessionStore.load(job.id)).toBeNull();

    // Explicit abortSession test
    await sessionStore.save({
      jobId: 'j-abort',
      uploadId: 'up-abort',
      key: 'uploads/abort.mp4',
      partSizeBytes: MIN_S3_PART_SIZE_BYTES,
      totalBytes,
      completedParts: [{ partNumber: 1, etag: '"e1"' }],
      updatedAt: Date.now(),
    });
    await coordinator.abortSession('j-abort');
    expect(abort).toHaveBeenCalledWith({ uploadId: 'up-abort', key: 'uploads/abort.mp4' });
    expect(await sessionStore.load('j-abort')).toBeNull();
  });
});
