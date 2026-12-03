import type { Clock } from '@rn-media-pipeline/core';

interface ScheduledTimer {
  id: number;
  fireAt: number;
  fn: () => void;
}

/**
 * Deterministic in-memory `Clock` implementation for unit and integration tests.
 * Timers fire in chronological order (with insertion-order tie-breaking) as time is advanced.
 */
export class FakeClock implements Clock {
  private currentTimeMs: number;
  private nextTimerId = 1;
  private readonly timers = new Map<number, ScheduledTimer>();

  constructor(initialTimeMs = 0) {
    if (!Number.isFinite(initialTimeMs)) {
      throw new RangeError(`initialTimeMs must be finite, received ${initialTimeMs}`);
    }
    this.currentTimeMs = initialTimeMs;
  }

  now(): number {
    return this.currentTimeMs;
  }

  setTimeout(fn: () => void, delayMs: number): number {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    const normalizedDelay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    this.timers.set(id, {
      id,
      fireAt: this.currentTimeMs + normalizedDelay,
      fn,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') {
      this.timers.delete(handle);
    }
  }

  get pendingTimerCount(): number {
    return this.timers.size;
  }

  advanceBy(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(
        `advanceBy duration must be a non-negative finite number, received ${ms}`,
      );
    }
    this.advanceTo(this.currentTimeMs + ms);
  }

  advanceTo(targetTimeMs: number): void {
    if (!Number.isFinite(targetTimeMs)) {
      throw new RangeError(`targetTimeMs must be finite, received ${targetTimeMs}`);
    }
    if (targetTimeMs < this.currentTimeMs) {
      throw new RangeError(
        `Cannot move FakeClock backwards from ${this.currentTimeMs} to ${targetTimeMs}`,
      );
    }

    while (true) {
      const next = this.findNextTimerDueBy(targetTimeMs);
      if (!next) {
        break;
      }
      this.timers.delete(next.id);
      this.currentTimeMs = next.fireAt;
      next.fn();
    }

    this.currentTimeMs = targetTimeMs;
  }

  runAllTimers(maxIterations = 10_000): number {
    let executed = 0;
    while (this.timers.size > 0) {
      if (executed >= maxIterations) {
        throw new Error(`FakeClock.runAllTimers exceeded maxIterations (${maxIterations})`);
      }
      const next = this.findEarliestTimer();
      if (!next) {
        break;
      }
      this.timers.delete(next.id);
      this.currentTimeMs = Math.max(this.currentTimeMs, next.fireAt);
      next.fn();
      executed += 1;
    }
    return executed;
  }

  private findNextTimerDueBy(targetTimeMs: number): ScheduledTimer | undefined {
    let best: ScheduledTimer | undefined;
    for (const timer of this.timers.values()) {
      if (timer.fireAt > targetTimeMs) {
        continue;
      }
      if (
        !best ||
        timer.fireAt < best.fireAt ||
        (timer.fireAt === best.fireAt && timer.id < best.id)
      ) {
        best = timer;
      }
    }
    return best;
  }

  private findEarliestTimer(): ScheduledTimer | undefined {
    let best: ScheduledTimer | undefined;
    for (const timer of this.timers.values()) {
      if (
        !best ||
        timer.fireAt < best.fireAt ||
        (timer.fireAt === best.fireAt && timer.id < best.id)
      ) {
        best = timer;
      }
    }
    return best;
  }
}
