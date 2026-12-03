import { createCorePipeline } from '@rn-media-pipeline/core';
import {
  FakeClock,
  FaultInjectionTransport,
  MemoryStorageAdapter,
} from '@rn-media-pipeline/testing';
import { describe, expect, it } from 'vitest';
import { createDiagnosticsCollector } from '../index';

describe('@rn-media-pipeline/devtools', () => {
  it('captures bounded events and exports a redacted JSON snapshot with zero leaked secrets', async () => {
    const clock = new FakeClock(10_000);
    const storage = new MemoryStorageAdapter();
    const transport = new FaultInjectionTransport({ clock });

    const pipeline = createCorePipeline({
      pipelineId: 'diag-test',
      storage,
      transport,
      clock,
      resolveRequest: async () => ({
        url: 'https://bucket.s3.amazonaws.com/file.jpg?X-Amz-Signature=super-secret-sig&token=abc',
        method: 'PUT',
        headers: {
          Authorization: 'Bearer top-secret-bearer',
          Cookie: 'session=secret-cookie',
        },
      }),
    });

    const collector = createDiagnosticsCollector(pipeline, { maxEvents: 3, clock });
    await pipeline.initialize();

    const done = new Promise<void>((resolve) => {
      pipeline.on('completed', () => resolve());
    });

    await pipeline.enqueue({
      id: 'job-secret-1',
      source: { uri: 'file:///docs/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg' },
      destination: { url: 'https://bucket.s3.amazonaws.com/file.jpg?token=leaked-query' },
      stagingMode: 'never',
    });

    await new Promise((r) => setTimeout(r, 10));
    clock.runAllTimers();
    await done;

    const snapshot = await collector.exportSnapshot();
    const serialized = JSON.stringify(snapshot);

    expect(snapshot.pipelineId).toBe('diag-test');
    expect(snapshot.events.length).toBeLessThanOrEqual(3);
    expect(snapshot.jobCounts.completed).toBe(1);
    expect(serialized).not.toContain('super-secret-sig');
    expect(serialized).not.toContain('top-secret-bearer');
    expect(serialized).not.toContain('secret-cookie');
    expect(serialized).not.toContain('leaked-query');

    collector.dispose();
    await pipeline.dispose();
  });
});
