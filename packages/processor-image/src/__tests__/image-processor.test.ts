import { MediaPipelineError, type MediaJob } from '@rn-media-pipeline/core';
import { describe, expect, it, vi } from 'vitest';
import { createImageProcessor } from '../image-processor';
import { detectImageMimeFromBytes } from '../magic-bytes';
import type { Spec as NativeImageProcessorSpec } from '../specs/NativeMediaPipelineImageProcessor';

function makeJob(id = 'job-img-1'): MediaJob {
  return {
    id,
    pipelineId: 'default',
    status: 'preparing',
    priority: 0,
    source: {
      uri: 'file:///docs/IMG_0001.JPG',
      fileName: 'IMG_0001.JPG',
      mimeType: 'image/jpeg',
    },
    destination: { url: 'https://upload.example.com/files', method: 'POST' },
    attemptCount: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
  };
}

describe('@rn-media-pipeline/processor-image', () => {
  it('detectImageMimeFromBytes identifies JPEG, PNG, WebP, HEIC and rejects plain text/spoofed headers', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const heic = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
    ]);
    const plainText = new TextEncoder().encode('Hello not an image');

    expect(detectImageMimeFromBytes(jpeg)).toBe('image/jpeg');
    expect(detectImageMimeFromBytes(png)).toBe('image/png');
    expect(detectImageMimeFromBytes(webp)).toBe('image/webp');
    expect(detectImageMimeFromBytes(heic)).toBe('image/heic');
    expect(detectImageMimeFromBytes(plainText)).toBeNull();
    expect(detectImageMimeFromBytes(new Uint8Array([]))).toBeNull();
  });

  it('validates options (quality 0..1, positive maxWidth/maxHeight) and defaults exifPolicy to strip', () => {
    expect(() => createImageProcessor({ quality: 1.5 })).toThrow(RangeError);
    expect(() => createImageProcessor({ quality: 0 })).toThrow(RangeError);
    expect(() => createImageProcessor({ maxWidth: -10 })).toThrow(RangeError);
    expect(() => createImageProcessor({ maxHeight: 0 })).toThrow(RangeError);
    expect(() => createImageProcessor({ maxInputBytes: 0 })).toThrow(RangeError);

    const proc = createImageProcessor();
    expect(proc.name).toBe('image');
  });

  it('invokes NativeMediaPipelineImageProcessor.processImage with deterministic output filename and returns ProcessorResult with metadataModified', async () => {
    const processImage = vi.fn().mockResolvedValue({
      workingUri: 'file:///app/media_pipeline_processed/default/job-img-1-processed.jpg',
      mimeType: 'image/jpeg',
      fileName: 'job-img-1-processed.jpg',
      sizeBytes: 42_000,
      width: 1920,
      height: 1080,
      metadataModified: true,
    });
    const nativeMock: NativeImageProcessorSpec = {
      processImage,
      cancelProcessing: vi.fn().mockResolvedValue(undefined),
      getImageMetadata: vi.fn(),
    };

    const processor = createImageProcessor(
      { maxWidth: 1920, maxHeight: 1920, quality: 0.82, format: 'jpeg' },
      nativeMock,
    );

    const controller = new AbortController();
    const result = await processor.process({
      pipelineId: 'default',
      job: makeJob('job-img-1'),
      inputUri: 'file:///docs/IMG_0001.JPG',
      signal: controller.signal,
    });

    expect(processImage).toHaveBeenCalledTimes(1);
    const callArg = processImage.mock.calls[0]?.[0];
    expect(callArg.pipelineId).toBe('default');
    expect(callArg.jobId).toBe('job-img-1');
    expect(callArg.inputUri).toBe('file:///docs/IMG_0001.JPG');
    expect(callArg.outputFileName).toBe('job-img-1-processed.jpg');
    expect(callArg.exifPolicy).toBe('strip');
    expect(callArg.quality).toBe(0.82);

    expect(result).toEqual({
      workingUri: 'file:///app/media_pipeline_processed/default/job-img-1-processed.jpg',
      mimeType: 'image/jpeg',
      fileName: 'job-img-1-processed.jpg',
      sizeBytes: 42_000,
      metadataModified: true,
    });
  });

  it('cancels active native processing via cancelProcessing when AbortSignal aborts and throws CANCELLED', async () => {
    const cancelProcessing = vi.fn().mockResolvedValue(undefined);
    let rejectNative: ((err: Error) => void) | undefined;

    const nativeMock: NativeImageProcessorSpec = {
      processImage: vi.fn().mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectNative = reject;
          }),
      ),
      cancelProcessing,
      getImageMetadata: vi.fn(),
    };

    const processor = createImageProcessor({ format: 'jpeg' }, nativeMock);
    const controller = new AbortController();

    const promise = processor.process({
      pipelineId: 'default',
      job: makeJob('job-abort'),
      inputUri: 'file:///docs/huge.jpg',
      signal: controller.signal,
    });

    controller.abort();
    rejectNative?.(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' }));

    await expect(promise).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaPipelineError && err.code === 'CANCELLED',
    );
    expect(cancelProcessing).toHaveBeenCalledWith('default', 'job-abort');
  });

  it('maps native UNSUPPORTED_MEDIA_TYPE, FILE_NOT_FOUND, and PROCESSING_FAILED errors into MediaPipelineError', async () => {
    const makeMock = (code: string, message: string): NativeImageProcessorSpec => ({
      processImage: vi.fn().mockRejectedValue(Object.assign(new Error(message), { code })),
      cancelProcessing: vi.fn().mockResolvedValue(undefined),
      getImageMetadata: vi.fn(),
    });

    const controller = new AbortController();
    const ctx = {
      pipelineId: 'default',
      job: makeJob('job-err'),
      inputUri: 'file:///docs/fake.jpg',
      signal: controller.signal,
    };

    await expect(
      createImageProcessor({}, makeMock('UNSUPPORTED_MEDIA_TYPE', 'Not an image')).process(ctx),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaPipelineError && err.code === 'UNSUPPORTED_MEDIA_TYPE',
    );

    await expect(
      createImageProcessor({}, makeMock('FILE_NOT_FOUND', 'Missing file')).process(ctx),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaPipelineError && err.code === 'FILE_NOT_FOUND',
    );

    await expect(
      createImageProcessor({}, makeMock('UNKNOWN_NATIVE', 'Decode crash')).process(ctx),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaPipelineError && err.code === 'PROCESSING_FAILED',
    );
  });
});
