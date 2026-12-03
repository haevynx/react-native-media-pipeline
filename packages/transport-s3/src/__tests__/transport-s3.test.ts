import { MediaPipelineError, type MediaJob } from '@rn-media-pipeline/core';
import { describe, expect, it, vi } from 'vitest';
import {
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
});
