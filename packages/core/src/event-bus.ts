import type { PipelineEventName, PipelineEvents } from './types';

export type PipelineEventListener<K extends PipelineEventName> = (
  payload: PipelineEvents[K],
) => void;

export interface PipelineEventBusOptions {
  onListenerError?: (event: PipelineEventName, error: unknown) => void;
}

interface ListenerEntry {
  fn: (payload: unknown) => void;
}

/**
 * Typed event bus for pipeline lifecycle events.
 * Isolates listener exceptions so one failing subscriber never disrupts others,
 * and returns idempotent unsubscribe functions.
 */
export class PipelineEventBus {
  private readonly listeners = new Map<PipelineEventName, Set<ListenerEntry>>();
  private readonly onListenerError:
    | ((event: PipelineEventName, error: unknown) => void)
    | undefined;

  constructor(options?: PipelineEventBusOptions) {
    this.onListenerError = options?.onListenerError;
  }

  on<K extends PipelineEventName>(event: K, listener: PipelineEventListener<K>): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set<ListenerEntry>();
      this.listeners.set(event, bucket);
    }

    const entry: ListenerEntry = {
      fn: listener as (payload: unknown) => void,
    };
    bucket.add(entry);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const currentBucket = this.listeners.get(event);
      if (currentBucket) {
        currentBucket.delete(entry);
        if (currentBucket.size === 0) {
          this.listeners.delete(event);
        }
      }
    };
  }

  emit<K extends PipelineEventName>(event: K, payload: PipelineEvents[K]): void {
    const bucket = this.listeners.get(event);
    if (!bucket || bucket.size === 0) {
      return;
    }

    // Snapshot listeners so unsubscriptions during emit do not disturb iteration
    const snapshot = [...bucket];
    for (const entry of snapshot) {
      try {
        entry.fn(payload);
      } catch (error: unknown) {
        this.onListenerError?.(event, error);
      }
    }
  }

  clear(event?: PipelineEventName): void {
    if (event !== undefined) {
      this.listeners.delete(event);
      return;
    }
    this.listeners.clear();
  }

  listenerCount(event?: PipelineEventName): number {
    if (event !== undefined) {
      return this.listeners.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const bucket of this.listeners.values()) {
      total += bucket.size;
    }
    return total;
  }
}
