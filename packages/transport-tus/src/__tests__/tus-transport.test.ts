import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTusUploadCoordinator,
  encodeTusMetadata,
  parseTusOffset,
  TUS_RESUMABLE_VERSION,
} from '../index';

interface StoredUpload {
  length: number;
  offset: number;
  metadata?: string;
  chunks: Buffer[];
}

function createLocalTusServer() {
  const uploads = new Map<string, StoredUpload>();
  let nextId = 0;
  let forceConflictOnce = false;

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const tusVersion = req.headers['tus-resumable'];
    if (tusVersion !== TUS_RESUMABLE_VERSION) {
      res.writeHead(412);
      res.end('Missing Tus-Resumable header');
      return;
    }

    if (req.method === 'POST' && url === '/files') {
      const length = Number(req.headers['upload-length']);
      nextId += 1;
      const id = `upload-${nextId}`;
      const record: StoredUpload = { length, offset: 0, chunks: [] };
      const meta = req.headers['upload-metadata'];
      if (typeof meta === 'string') {
        record.metadata = meta;
      }
      uploads.set(id, record);
      res.writeHead(201, {
        'Tus-Resumable': TUS_RESUMABLE_VERSION,
        Location: `/files/${id}`,
      });
      res.end();
      return;
    }

    const match = /^\/files\/([^/]+)$/.exec(url);
    const id = match?.[1];
    const record = id ? uploads.get(id) : undefined;

    if (!record || !id) {
      res.writeHead(404, { 'Tus-Resumable': TUS_RESUMABLE_VERSION });
      res.end();
      return;
    }

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Tus-Resumable': TUS_RESUMABLE_VERSION,
        'Upload-Offset': String(record.offset),
        'Upload-Length': String(record.length),
      });
      res.end();
      return;
    }

    if (req.method === 'DELETE') {
      uploads.delete(id);
      res.writeHead(204, { 'Tus-Resumable': TUS_RESUMABLE_VERSION });
      res.end();
      return;
    }

    if (req.method === 'PATCH') {
      const clientOffset = Number(req.headers['upload-offset']);
      const bodyParts: Buffer[] = [];
      req.on('data', (d: Buffer) => bodyParts.push(d));
      req.on('end', () => {
        if (forceConflictOnce) {
          forceConflictOnce = false;
          res.writeHead(409, { 'Tus-Resumable': TUS_RESUMABLE_VERSION });
          res.end();
          return;
        }
        if (clientOffset !== record.offset) {
          res.writeHead(409, { 'Tus-Resumable': TUS_RESUMABLE_VERSION });
          res.end();
          return;
        }
        const chunk = Buffer.concat(bodyParts);
        record.chunks.push(chunk);
        record.offset += chunk.byteLength;
        res.writeHead(204, {
          'Tus-Resumable': TUS_RESUMABLE_VERSION,
          'Upload-Offset': String(record.offset),
        });
        res.end();
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return {
    server,
    uploads,
    triggerConflictOnce: () => {
      forceConflictOnce = true;
    },
  };
}

describe('@rn-media-pipeline/transport-tus', () => {
  const tusServer = createLocalTusServer();
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      tusServer.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = tusServer.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/files`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      tusServer.server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('encodes UTF-8 tus metadata and parses Upload-Offset headers', () => {
    const encoded = encodeTusMetadata({
      filename: 'ảnh-hồ-sơ.jpg',
      contentType: 'image/jpeg',
      emptyFlag: '',
      ignored: undefined,
    });
    expect(encoded).toContain('filename ');
    expect(encoded).toContain('contentType aW1hZ2UvanBlZw==');
    expect(encoded).toContain(',emptyFlag');
    expect(encoded).not.toContain('ignored');

    expect(parseTusOffset({ 'Upload-Offset': '4096' })).toBe(4096);
    expect(parseTusOffset(new Headers({ 'upload-offset': '0' }))).toBe(0);
    expect(parseTusOffset({})).toBeNull();
  });

  it('creates and uploads a multi-chunk file with byte-exact reassembly', async () => {
    const payload = new Uint8Array(25);
    for (let i = 0; i < payload.length; i++) payload[i] = i + 1;

    const progressFractions: number[] = [];
    const tus = createTusUploadCoordinator({
      endpoint: baseUrl,
      chunkSizeBytes: 10,
      resolveHeaders: () => ({ Authorization: 'Bearer dynamic-token' }),
    });

    const result = await tus.uploadFile({
      totalBytes: payload.byteLength,
      metadata: { filename: 'demo.bin', contentType: 'application/octet-stream' },
      readChunk: (offset, length) => payload.subarray(offset, offset + length),
      onProgress: (ev) => progressFractions.push(ev.fraction),
    });

    expect(result.chunksSent).toBe(3);
    expect(result.resumedFromOffset).toBe(0);
    expect(progressFractions.at(-1)).toBe(1);

    const id = result.uploadUrl.split('/').pop() ?? '';
    const stored = tusServer.uploads.get(id);
    expect(stored?.offset).toBe(25);
    expect(Buffer.concat(stored?.chunks ?? []).equals(Buffer.from(payload))).toBe(true);
  });

  it('resumes from exact server HEAD offset after mid-upload cancellation', async () => {
    const payload = new Uint8Array(30);
    for (let i = 0; i < payload.length; i++) payload[i] = 100 + i;

    const tus = createTusUploadCoordinator({ endpoint: baseUrl, chunkSizeBytes: 10 });
    const controller = new AbortController();
    let savedUploadUrl = '';

    await expect(
      tus.uploadFile({
        totalBytes: payload.byteLength,
        readChunk: (offset, length) => payload.subarray(offset, offset + length),
        onUploadCreated: (url) => {
          savedUploadUrl = url;
        },
        onProgress: ({ bytesSent }) => {
          if (bytesSent >= 10) controller.abort();
        },
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);

    expect(savedUploadUrl).toContain('/files/');

    // Resume using savedUploadUrl — should HEAD offset=10 and send only remaining 2 chunks
    const resumed = await tus.uploadFile({
      uploadUrl: savedUploadUrl,
      totalBytes: payload.byteLength,
      readChunk: (offset, length) => payload.subarray(offset, offset + length),
    });

    expect(resumed.resumedFromOffset).toBe(10);
    expect(resumed.chunksSent).toBe(2);

    const id = savedUploadUrl.split('/').pop() ?? '';
    const stored = tusServer.uploads.get(id);
    expect(Buffer.concat(stored?.chunks ?? []).equals(Buffer.from(payload))).toBe(true);
  });

  it('automatically resyncs offset on 409 Conflict and supports DELETE termination', async () => {
    const payload = new Uint8Array(16).fill(42);
    const tus = createTusUploadCoordinator({ endpoint: baseUrl, chunkSizeBytes: 8 });
    tusServer.triggerConflictOnce();

    const result = await tus.uploadFile({
      totalBytes: payload.byteLength,
      readChunk: (offset, length) => payload.subarray(offset, offset + length),
    });

    expect(result.chunksSent).toBe(2);
    const id = result.uploadUrl.split('/').pop() ?? '';
    expect(tusServer.uploads.has(id)).toBe(true);

    await tus.terminateUpload(result.uploadUrl);
    expect(tusServer.uploads.has(id)).toBe(false);
  });
});
