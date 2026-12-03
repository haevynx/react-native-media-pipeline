import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ActiveTransferSnapshot,
  MediaPipelineErrorCode,
  TransportAdapter,
  TransportCapabilities,
  TransportProgressEvent,
  TransportStartResult,
  TransportStateChangeEvent,
  TransportUploadContext,
} from '@rn-media-pipeline/core';

export interface RouteResponseConfig {
  status: number;
  headers?: Record<string, string>;
  body?: string;
  delayMs?: number;
}

export interface RecordedHttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Uint8Array;
  status: number;
}

export interface HttpTestServer {
  readonly baseUrl: string;
  readonly port: number;
  readonly requests: RecordedHttpRequest[];
  setRouteBehavior(path: string, responses: RouteResponseConfig[]): void;
  close(): Promise<void>;
}

export async function createHttpTestServer(): Promise<HttpTestServer> {
  const routeQueues = new Map<string, RouteResponseConfig[]>();
  const requests: RecordedHttpRequest[] = [];
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = parsedUrl.pathname;
    const chunks: Buffer[] = [];

    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });

    req.on('end', () => {
      const bodyBuffer = Buffer.concat(chunks);
      const queue = routeQueues.get(path);
      let behavior: RouteResponseConfig = { status: 200 };
      if (queue && queue.length > 0) {
        behavior =
          queue.length > 1 ? (queue.shift() ?? { status: 200 }) : (queue[0] ?? { status: 200 });
      }

      const recorded: RecordedHttpRequest = {
        method: req.method ?? 'GET',
        path,
        headers: { ...req.headers },
        body: new Uint8Array(bodyBuffer),
        status: behavior.status,
      };
      requests.push(recorded);

      const sendResponse = () => {
        if (res.writableEnded || req.destroyed) {
          return;
        }
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(behavior.headers ?? {}),
        };

        if (behavior.status >= 200 && behavior.status < 300 && !headers.ETag && !headers.etag) {
          const digest = crypto.createHash('sha256').update(bodyBuffer).digest('hex').slice(0, 16);
          headers.ETag = `"${digest}"`;
        }

        const responseBody =
          behavior.body ??
          JSON.stringify({
            bytesReceived: bodyBuffer.byteLength,
            etag: headers.ETag ?? headers.etag ?? null,
          });

        res.writeHead(behavior.status, headers);
        res.end(responseBody);
      };

      if (behavior.delayMs && behavior.delayMs > 0) {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          sendResponse();
        }, behavior.delayMs);
        pendingTimers.add(timer);
        req.on('close', () => {
          clearTimeout(timer);
          pendingTimers.delete(timer);
        });
      } else {
        sendResponse();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    requests,
    setRouteBehavior(path: string, responses: RouteResponseConfig[]): void {
      routeQueues.set(path, [...responses]);
    },
    async close(): Promise<void> {
      for (const timer of pendingTimers) {
        clearTimeout(timer);
      }
      pendingTimers.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    },
  };
}

export interface NodeHttpTransportOptions {
  readFile: (uri: string) => Promise<Uint8Array>;
}

interface ActiveNodeTransfer {
  pipelineId: string;
  jobId: string;
  nativeTaskId: string;
  req: http.ClientRequest;
  bytesSent: number;
  totalBytes: number;
  cancelled: boolean;
}

function mapHttpStatusToErrorCode(status: number): MediaPipelineErrorCode {
  if (status === 401 || status === 403) {
    return 'AUTHENTICATION_FAILED';
  }
  if (status === 429) {
    return 'RATE_LIMITED';
  }
  return 'HTTP_ERROR';
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n"]/g, '_');
}

function buildMultipartBody(
  fileBytes: Uint8Array,
  fieldName: string,
  fileName: string,
  mimeType: string,
  fields?: Record<string, string>,
): { boundary: string; body: Buffer } {
  const boundary = `----MediaPipelineBoundary${crypto.randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];

  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${sanitizeHeaderValue(key)}"\r\n\r\n${value}\r\n`,
          'utf8',
        ),
      );
    }
  }

  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${sanitizeHeaderValue(fieldName)}"; filename="${sanitizeHeaderValue(fileName)}"\r\nContent-Type: ${sanitizeHeaderValue(mimeType)}\r\n\r\n`,
      'utf8',
    ),
  );
  parts.push(Buffer.from(fileBytes));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

  return {
    boundary,
    body: Buffer.concat(parts),
  };
}

function normalizeResponseHeaders(rawHeaders: http.IncomingHttpHeaders): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof value === 'string') {
      normalized[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      normalized[key.toLowerCase()] = value.join(', ');
    }
  }
  return normalized;
}

export class NodeHttpTransport implements TransportAdapter {
  readonly capabilities: TransportCapabilities = {
    supportsBackground: false,
    supportsPause: false,
    supportsMultipart: true,
  };

  private readonly readFile: (uri: string) => Promise<Uint8Array>;
  private readonly progressListeners = new Set<(event: TransportProgressEvent) => void>();
  private readonly stateListeners = new Set<(event: TransportStateChangeEvent) => void>();
  private readonly active = new Map<string, ActiveNodeTransfer>();
  private taskCounter = 0;

  constructor(options: NodeHttpTransportOptions) {
    this.readFile = options.readFile;
  }

  async upload(context: TransportUploadContext): Promise<TransportStartResult> {
    this.taskCounter += 1;
    const nativeTaskId = `node-http-task-${this.taskCounter}`;
    const fileBytes = await this.readFile(context.fileUri);

    const url = new URL(context.request.url);
    const method = context.request.method ?? (context.uploadType === 'multipart' ? 'POST' : 'PUT');
    const headers: Record<string, string> = {
      ...(context.request.headers ?? {}),
    };

    let body: Buffer;
    if (context.uploadType === 'multipart') {
      const multipart = buildMultipartBody(
        fileBytes,
        context.fieldName ?? 'file',
        context.job.source.fileName,
        context.job.source.mimeType,
        context.request.fields,
      );
      body = multipart.body;
      headers['Content-Type'] = `multipart/form-data; boundary=${multipart.boundary}`;
    } else {
      body = Buffer.from(fileBytes);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = context.job.source.mimeType;
      }
    }

    headers['Content-Length'] = String(body.byteLength);

    const req = http.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      },
      (res) => {
        const responseChunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          responseChunks.push(chunk);
        });
        res.on('end', () => {
          const transfer = this.active.get(nativeTaskId);
          if (!transfer || transfer.cancelled) {
            return;
          }
          this.active.delete(nativeTaskId);

          const httpStatus = res.statusCode ?? 0;
          const responseHeaders = normalizeResponseHeaders(res.headers);
          const responseBody = context.captureResponse
            ? Buffer.concat(responseChunks).toString('utf8')
            : undefined;

          if (httpStatus >= 200 && httpStatus < 300) {
            this.emitState({
              pipelineId: context.pipelineId,
              jobId: context.job.id,
              nativeTaskId,
              status: 'completed',
              httpStatus,
              responseHeaders,
              ...(responseBody !== undefined ? { responseBody } : {}),
            });
          } else {
            this.emitState({
              pipelineId: context.pipelineId,
              jobId: context.job.id,
              nativeTaskId,
              status: 'failed',
              httpStatus,
              responseHeaders,
              ...(responseBody !== undefined ? { responseBody } : {}),
              errorCode: mapHttpStatusToErrorCode(httpStatus),
              errorMessage: `HTTP ${httpStatus}`,
            });
          }
        });
      },
    );

    const activeTransfer: ActiveNodeTransfer = {
      pipelineId: context.pipelineId,
      jobId: context.job.id,
      nativeTaskId,
      req,
      bytesSent: 0,
      totalBytes: body.byteLength,
      cancelled: false,
    };
    this.active.set(nativeTaskId, activeTransfer);

    req.on('error', (err) => {
      const transfer = this.active.get(nativeTaskId);
      if (!transfer || transfer.cancelled) {
        return;
      }
      this.active.delete(nativeTaskId);
      this.emitState({
        pipelineId: context.pipelineId,
        jobId: context.job.id,
        nativeTaskId,
        status: 'failed',
        errorCode: 'NETWORK_UNAVAILABLE',
        errorMessage: err.message,
      });
    });

    req.end(body, () => {
      const transfer = this.active.get(nativeTaskId);
      if (!transfer || transfer.cancelled) {
        return;
      }
      transfer.bytesSent = body.byteLength;
      const progressEvent: TransportProgressEvent = {
        pipelineId: context.pipelineId,
        jobId: context.job.id,
        nativeTaskId,
        bytesSent: body.byteLength,
        totalBytes: body.byteLength,
      };
      context.onProgress?.(progressEvent);
      for (const listener of this.progressListeners) {
        listener(progressEvent);
      }
    });

    return { nativeTaskId };
  }

  async cancel(pipelineId: string, nativeTaskId: string): Promise<void> {
    const transfer = this.active.get(nativeTaskId);
    if (!transfer || transfer.pipelineId !== pipelineId) {
      return;
    }
    transfer.cancelled = true;
    this.active.delete(nativeTaskId);
    transfer.req.destroy();
    this.emitState({
      pipelineId: transfer.pipelineId,
      jobId: transfer.jobId,
      nativeTaskId: transfer.nativeTaskId,
      status: 'cancelled',
    });
  }

  async getActiveTransfers(pipelineId: string): Promise<ActiveTransferSnapshot[]> {
    const snapshots: ActiveTransferSnapshot[] = [];
    for (const transfer of this.active.values()) {
      if (transfer.pipelineId !== pipelineId) {
        continue;
      }
      snapshots.push({
        pipelineId: transfer.pipelineId,
        jobId: transfer.jobId,
        nativeTaskId: transfer.nativeTaskId,
        nativeStatus: 'running',
        bytesSent: transfer.bytesSent,
        totalBytes: transfer.totalBytes,
      });
    }
    return snapshots;
  }

  onProgress(listener: (event: TransportProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  onStateChange(listener: (event: TransportStateChangeEvent) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private emitState(event: TransportStateChangeEvent): void {
    for (const listener of this.stateListeners) {
      listener(event);
    }
  }
}
