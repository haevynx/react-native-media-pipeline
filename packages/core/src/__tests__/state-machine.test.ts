import { describe, expect, test } from 'vitest';
import { InvalidStateTransitionError } from '../errors';
import { assertTransition, canTransition, isTerminalStatus } from '../state-machine';
import type { JobStatus } from '../types';

const ALL_STATUSES: readonly JobStatus[] = [
  'queued',
  'preparing',
  'ready',
  'uploading',
  'retry_wait',
  'verifying',
  'completed',
  'failed',
  'cancelled',
  'paused',
];

describe('state machine', () => {
  test('allows all documented transitions in the spec transition table', () => {
    const expectedAllowed: Record<JobStatus, readonly JobStatus[]> = {
      queued: ['preparing', 'ready', 'cancelled'],
      preparing: ['ready', 'retry_wait', 'failed', 'cancelled'],
      ready: ['uploading', 'cancelled'],
      uploading: ['verifying', 'completed', 'retry_wait', 'failed', 'cancelled'],
      paused: ['uploading', 'cancelled'],
      retry_wait: ['preparing', 'ready', 'cancelled'],
      verifying: ['completed', 'retry_wait', 'failed', 'cancelled'],
      failed: ['queued'],
      cancelled: ['queued'],
      completed: [],
    };

    for (const from of ALL_STATUSES) {
      const allowedSet = new Set(expectedAllowed[from]);
      for (const to of ALL_STATUSES) {
        const expected = allowedSet.has(to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
        if (expected) {
          expect(() => assertTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertTransition(from, to)).toThrow(InvalidStateTransitionError);
        }
      }
    }
  });

  test('rejects completed -> any state with InvalidStateTransitionError', () => {
    for (const target of ALL_STATUSES) {
      expect(canTransition('completed', target)).toBe(false);
      expect(canTransition('completed', target, { supportsPause: true })).toBe(false);
      expect(() => assertTransition('completed', target)).toThrow(InvalidStateTransitionError);
    }
  });

  test('rejects uploading -> paused when supportsPause is false, allows when true', () => {
    expect(canTransition('uploading', 'paused')).toBe(false);
    expect(canTransition('uploading', 'paused', { supportsPause: false })).toBe(false);
    expect(() => assertTransition('uploading', 'paused', { supportsPause: false })).toThrow(
      InvalidStateTransitionError,
    );

    expect(canTransition('uploading', 'paused', { supportsPause: true })).toBe(true);
    expect(() => assertTransition('uploading', 'paused', { supportsPause: true })).not.toThrow();
  });

  test('allows failed -> queued and cancelled -> queued for explicit retry', () => {
    expect(canTransition('failed', 'queued')).toBe(true);
    expect(() => assertTransition('failed', 'queued')).not.toThrow();

    expect(canTransition('cancelled', 'queued')).toBe(true);
    expect(() => assertTransition('cancelled', 'queued')).not.toThrow();
  });

  test('identifies terminal statuses accurately', () => {
    expect(isTerminalStatus('completed')).toBe(true);
    expect(isTerminalStatus('failed')).toBe(true);
    expect(isTerminalStatus('cancelled')).toBe(true);

    expect(isTerminalStatus('queued')).toBe(false);
    expect(isTerminalStatus('preparing')).toBe(false);
    expect(isTerminalStatus('ready')).toBe(false);
    expect(isTerminalStatus('uploading')).toBe(false);
    expect(isTerminalStatus('retry_wait')).toBe(false);
    expect(isTerminalStatus('verifying')).toBe(false);
    expect(isTerminalStatus('paused')).toBe(false);
  });
});
