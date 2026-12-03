import {
  type ActiveTransferSnapshot,
  type Clock,
  type MediaPipelineErrorCode,
  type PlatformCapabilities,
  redactHeaders,
  systemClock,
  type TransportAdapter,
  type TransportCapabilities,
  type TransportProgressEvent,
  type TransportStartResult,
  type TransportStateChangeEvent,
  type TransportUploadContext,
} from '@rn-media-pipeline/core';

export type FaultScenario =
  | {
      type: 'succeed';
      httpStatus?: number;
      responseHeaders?: Record<string, string>;
      responseBody?: string;
      progressSteps?: number[];
      stepDelayMs?: number;
      duplicateCompletionDelayMs?: number;
    }
  | {
      type: 'http_error';
      httpStatus: number;
      retryAfter?: string;
      responseHeaders?: Record<string, string>;
      responseBody?: string;
      errorMessage?: string;
      delayMs?: number;
      progressSteps?: number[];
      stepDelayMs?: number;
    }
  | {
      type: 'timeout';
      errorMessage?: string;
      delayMs?: number;
    }
  | {
      type: 'network_error';
      errorCode?: MediaPipelineErrorCode;
      errorMessage?: string;
      delayMs?: number;
    }
  | {
      type: 'hang';
      progressSteps?: number[];
      stepDelayMs?: number;
    }
  | {
      type: 'delayed_duplicate';
      httpStatus?: number;
      responseHeaders?: Record<string, string>;
      responseBody?: string;
      firstDelayMs?: number;
      duplicateDelayMs: number;
    };

export interface FaultInjectionTransportOptions {
  clock?: Clock;
  capabilities?: Partial<TransportCapabilities>;
  defaultScenario?: FaultScenario;
}

interface TrackedTransfer {
  snapshot: ActiveTransferSnapshot;
  timers: unknown[];
  cancelled: boolean;
}

const DEFAULT_SCENARIO: FaultScenario = {
  type: 'succeed',
  httpStatus: 200,
  progressSteps: [0.5, 1],
  stepDelayMs: 10,
};

/**
 * Deterministic `TransportAdapter` test double supporting scripted outcomes:
 * progress emissions, 429 rate limits (with `Retry-After`), 500 server errors,
 * timeouts, hangs/cancellations, delayed duplicate completion events, and
 * pre-seeded active transfers for reconciliation testing.
 */
export class FaultInjectionTransport implements TransportAdapter {
  readonly capabilities: TransportCapabilities;

  private readonly clock: Clock;
  private readonly defaultScenario: FaultScenario;
  private readonly scenarioQueue: FaultScenario[] = [];
  private readonly jobScenarios = new Map<string, FaultScenario[]>();
  private readonly transfers = new Map<string, TrackedTransfer>();
  private readonly progressListeners = new Set<(event: TransportProgressEvent) => void>();
  private readonly stateChangeListeners = new Set<(event: TransportStateChangeEvent) => void>();
  private readonly recordedUploads: TransportUploadContext[] = [];
  private readonly cancelledTaskIds: string[] = [];
  private nextTaskSeq = 1;

  constructor(options?: FaultInjectionTransportOptions) {
    this.clock = options?.clock ?? systemClock;
    this.defaultScenario = options?.defaultScenario ?? DEFAULT_SCENARIO;
    this.capabilities = {
      supportsBackground: options?.capabilities?.supportsBackground ?? true,
      supportsPause: options?.capabilities?.supportsPause ?? false,
      supportsMultipart: options?.capabilities?.supportsMultipart ?? true,
    };
  }

  enqueueScenario(scenario: FaultScenario): void {
    this.scenarioQueue.push(scenario);
  }

  enqueueScenarios(scenarios: readonly FaultScenario[]): void {
    this.scenarioQueue.push(...scenarios);
  }

  setScenarioForJob(jobId: string, scenario: FaultScenario): void {
    let queue = this.jobScenarios.get(jobId);
    if (!queue) {
      queue = [];
      this.jobScenarios.set(jobId, queue);
    }
    queue.push(scenario);
  }

  seedActiveTransfer(snapshot: ActiveTransferSnapshot): void {
    const key = this.transferKey(snapshot.pipelineId, snapshot.nativeTaskId);
    this.transfers.set(key, {
      snapshot: { ...snapshot },
      timers: [],
      cancelled: snapshot.nativeStatus === 'cancelled',
    });
  }

  getRecordedUploads(): readonly TransportUploadContext[] {
    return this.recordedUploads;
  }

  getCancelledTaskIds(): readonly string[] {
    return this.cancelledTaskIds;
  }

  emitProgress(event: TransportProgressEvent): void {
    for (const listener of [...this.progressListeners]) {
      listener(event);
    }
  }

  emitStateChange(event: TransportStateChangeEvent): void {
    for (const listener of [...this.stateChangeListeners]) {
      listener(event);
    }
  }

  async upload(context: TransportUploadContext): Promise<TransportStartResult> {
    this.recordedUploads.push(context);

    const nativeTaskId = `fault-task-${this.nextTaskSeq}`;
    this.nextTaskSeq += 1;

    const totalBytes = context.job.preparedSizeBytes ?? context.job.source.sizeBytes ?? 1_000;
    const key = this.transferKey(context.pipelineId, nativeTaskId);
    const tracked: TrackedTransfer = {
      snapshot: {
        pipelineId: context.pipelineId,
        jobId: context.job.id,
        nativeTaskId,
        nativeStatus: 'running',
        bytesSent: 0,
        totalBytes,
      },
      timers: [],
      cancelled: false,
    };
    this.transfers.set(key, tracked);

    const scenario = this.consumeScenario(context.job.id);
    this.runScenario(context, tracked, scenario);

    return { nativeTaskId };
  }

  async cancel(pipelineId: string, nativeTaskId: string): Promise<void> {
    this.cancelledTaskIds.push(nativeTaskId);
    const key = this.transferKey(pipelineId, nativeTaskId);
    const tracked = this.transfers.get(key);
    if (!tracked || tracked.cancelled) {
      return;
    }

    tracked.cancelled = true;
    for (const handle of tracked.timers) {
      this.clock.clearTimeout(handle);
    }
    tracked.timers.length = 0;
    tracked.snapshot.nativeStatus = 'cancelled';
    tracked.snapshot.errorCode = 'CANCELLED';
    tracked.snapshot.errorMessageSafe = 'Transfer cancelled';

    this.emitStateChange({
      pipelineId,
      jobId: tracked.snapshot.jobId,
      nativeTaskId,
      status: 'cancelled',
      errorCode: 'CANCELLED',
      errorMessage: 'Transfer cancelled',
    });
  }

  async getActiveTransfers(pipelineId: string): Promise<ActiveTransferSnapshot[]> {
    const snapshots: ActiveTransferSnapshot[] = [];
    for (const tracked of this.transfers.values()) {
      if (tracked.snapshot.pipelineId === pipelineId) {
        snapshots.push({ ...tracked.snapshot });
      }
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
    this.stateChangeListeners.add(listener);
    return () => {
      this.stateChangeListeners.delete(listener);
    };
  }

  async getPlatformCapabilities(): Promise<PlatformCapabilities> {
    return {
      platform: 'memory',
      osVersion: 'test',
      supportsBackground: this.capabilities.supportsBackground,
      supportsPause: this.capabilities.supportsPause,
      supportsMultipart: this.capabilities.supportsMultipart,
      maxRecommendedConcurrency: 3,
    };
  }

  private consumeScenario(jobId: string): FaultScenario {
    const perJob = this.jobScenarios.get(jobId);
    if (perJob && perJob.length > 0) {
      const next = perJob.shift();
      if (next) {
        return next;
      }
    }

    const queued = this.scenarioQueue.shift();
    if (queued) {
      return queued;
    }

    return this.defaultScenario;
  }

  private scheduleTimer(tracked: TrackedTransfer, delayMs: number, fn: () => void): void {
    const handle = this.clock.setTimeout(() => {
      if (tracked.cancelled) {
        return;
      }
      fn();
    }, delayMs);
    tracked.timers.push(handle);
  }

  private scheduleProgressSteps(
    context: TransportUploadContext,
    tracked: TrackedTransfer,
    steps: readonly number[] | undefined,
    stepDelayMs: number,
  ): number {
    if (!steps || steps.length === 0) {
      return 0;
    }

    let elapsed = 0;
    for (const rawFraction of steps) {
      elapsed += stepDelayMs;
      const clamped = Math.min(1, Math.max(0, rawFraction));
      const bytesSent = Math.round(tracked.snapshot.totalBytes * clamped);
      this.scheduleTimer(tracked, elapsed, () => {
        tracked.snapshot.bytesSent = bytesSent;
        const progressEvent: TransportProgressEvent = {
          pipelineId: context.pipelineId,
          jobId: context.job.id,
          nativeTaskId: tracked.snapshot.nativeTaskId,
          bytesSent,
          totalBytes: tracked.snapshot.totalBytes,
        };
        context.onProgress?.(progressEvent);
        this.emitProgress(progressEvent);
      });
    }
    return elapsed;
  }

  private runScenario(
    context: TransportUploadContext,
    tracked: TrackedTransfer,
    scenario: FaultScenario,
  ): void {
    switch (scenario.type) {
      case 'succeed': {
        const stepDelay = scenario.stepDelayMs ?? 10;
        const progressEnd = this.scheduleProgressSteps(
          context,
          tracked,
          scenario.progressSteps,
          stepDelay,
        );
        const finishAt = progressEnd + stepDelay;
        const httpStatus = scenario.httpStatus ?? 200;

        this.scheduleTimer(tracked, finishAt, () => {
          this.completeTransfer(
            context,
            tracked,
            httpStatus,
            scenario.responseHeaders,
            scenario.responseBody,
          );
        });

        if (scenario.duplicateCompletionDelayMs !== undefined) {
          this.scheduleTimer(tracked, finishAt + scenario.duplicateCompletionDelayMs, () => {
            this.emitCompletedEvent(
              context,
              tracked,
              httpStatus,
              scenario.responseHeaders,
              scenario.responseBody,
            );
          });
        }
        break;
      }

      case 'http_error': {
        const stepDelay = scenario.stepDelayMs ?? 10;
        const progressEnd = this.scheduleProgressSteps(
          context,
          tracked,
          scenario.progressSteps,
          stepDelay,
        );
        const failAt = progressEnd + (scenario.delayMs ?? 10);
        const headers: Record<string, string> = { ...(scenario.responseHeaders ?? {}) };
        if (scenario.retryAfter !== undefined) {
          headers['retry-after'] = scenario.retryAfter;
        }
        const errorCode: MediaPipelineErrorCode =
          scenario.httpStatus === 429
            ? 'RATE_LIMITED'
            : scenario.httpStatus === 401 || scenario.httpStatus === 403
              ? 'AUTHENTICATION_FAILED'
              : 'HTTP_ERROR';
        const errorMessage = scenario.errorMessage ?? `HTTP error ${scenario.httpStatus}`;

        this.scheduleTimer(tracked, failAt, () => {
          tracked.snapshot.nativeStatus = 'failed';
          tracked.snapshot.httpStatus = scenario.httpStatus;
          tracked.snapshot.errorCode = errorCode;
          tracked.snapshot.errorMessageSafe = errorMessage;
          if (Object.keys(headers).length > 0) {
            tracked.snapshot.responseHeadersSafe = redactHeaders(headers);
          }
          if (scenario.responseBody !== undefined) {
            tracked.snapshot.responseBodySafe = scenario.responseBody;
          }

          const event: TransportStateChangeEvent = {
            pipelineId: context.pipelineId,
            jobId: context.job.id,
            nativeTaskId: tracked.snapshot.nativeTaskId,
            status: 'failed',
            httpStatus: scenario.httpStatus,
            errorCode,
            errorMessage,
          };
          if (Object.keys(headers).length > 0) {
            event.responseHeaders = headers;
          }
          if (scenario.responseBody !== undefined) {
            event.responseBody = scenario.responseBody;
          }
          this.emitStateChange(event);
        });
        break;
      }

      case 'timeout': {
        const delayMs = scenario.delayMs ?? 10;
        const errorMessage = scenario.errorMessage ?? 'Network request timed out';
        this.scheduleTimer(tracked, delayMs, () => {
          tracked.snapshot.nativeStatus = 'failed';
          tracked.snapshot.errorCode = 'NETWORK_TIMEOUT';
          tracked.snapshot.errorMessageSafe = errorMessage;
          this.emitStateChange({
            pipelineId: context.pipelineId,
            jobId: context.job.id,
            nativeTaskId: tracked.snapshot.nativeTaskId,
            status: 'failed',
            errorCode: 'NETWORK_TIMEOUT',
            errorMessage,
          });
        });
        break;
      }

      case 'network_error': {
        const delayMs = scenario.delayMs ?? 10;
        const errorCode = scenario.errorCode ?? 'NETWORK_UNAVAILABLE';
        const errorMessage = scenario.errorMessage ?? 'Network unavailable';
        this.scheduleTimer(tracked, delayMs, () => {
          tracked.snapshot.nativeStatus = 'failed';
          tracked.snapshot.errorCode = errorCode;
          tracked.snapshot.errorMessageSafe = errorMessage;
          this.emitStateChange({
            pipelineId: context.pipelineId,
            jobId: context.job.id,
            nativeTaskId: tracked.snapshot.nativeTaskId,
            status: 'failed',
            errorCode,
            errorMessage,
          });
        });
        break;
      }

      case 'hang': {
        const stepDelay = scenario.stepDelayMs ?? 10;
        this.scheduleProgressSteps(context, tracked, scenario.progressSteps, stepDelay);
        break;
      }

      case 'delayed_duplicate': {
        const firstDelay = scenario.firstDelayMs ?? 10;
        const httpStatus = scenario.httpStatus ?? 200;
        this.scheduleTimer(tracked, firstDelay, () => {
          this.completeTransfer(
            context,
            tracked,
            httpStatus,
            scenario.responseHeaders,
            scenario.responseBody,
          );
        });
        this.scheduleTimer(tracked, firstDelay + scenario.duplicateDelayMs, () => {
          this.emitCompletedEvent(
            context,
            tracked,
            httpStatus,
            scenario.responseHeaders,
            scenario.responseBody,
          );
        });
        break;
      }
    }
  }

  private completeTransfer(
    context: TransportUploadContext,
    tracked: TrackedTransfer,
    httpStatus: number,
    responseHeaders?: Record<string, string>,
    responseBody?: string,
  ): void {
    tracked.snapshot.nativeStatus = 'completed';
    tracked.snapshot.bytesSent = tracked.snapshot.totalBytes;
    tracked.snapshot.httpStatus = httpStatus;
    if (responseHeaders !== undefined) {
      tracked.snapshot.responseHeadersSafe = redactHeaders(responseHeaders);
    }
    if (responseBody !== undefined) {
      tracked.snapshot.responseBodySafe = responseBody;
    }

    this.emitCompletedEvent(context, tracked, httpStatus, responseHeaders, responseBody);
  }

  private emitCompletedEvent(
    context: TransportUploadContext,
    tracked: TrackedTransfer,
    httpStatus: number,
    responseHeaders?: Record<string, string>,
    responseBody?: string,
  ): void {
    const event: TransportStateChangeEvent = {
      pipelineId: context.pipelineId,
      jobId: context.job.id,
      nativeTaskId: tracked.snapshot.nativeTaskId,
      status: 'completed',
      httpStatus,
    };
    if (responseHeaders !== undefined) {
      event.responseHeaders = responseHeaders;
    }
    if (responseBody !== undefined) {
      event.responseBody = responseBody;
    }
    this.emitStateChange(event);
  }

  private transferKey(pipelineId: string, nativeTaskId: string): string {
    return `${pipelineId}\0${nativeTaskId}`;
  }
}
