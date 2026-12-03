import { describe, expect, test } from 'vitest';
import { computeRetryDelayMs, DEFAULT_RETRY_POLICY } from '../retry-policy';
import type { RetryPolicy } from '../types';

describe('retry-policy', () => {
  test('applies exponential backoff with full jitter bounded by maxDelayMs (default 1000..60000ms)', () => {
    expect(DEFAULT_RETRY_POLICY).toEqual({
      maxAttempts: 5,
      initialDelayMs: 1_000,
      maxDelayMs: 60_000,
      backoff: 'exponential',
    });

    // rng = 1 produces the upper bound of full jitter: min(maxDelayMs, initialDelayMs * 2^(attempt-1))
    expect(computeRetryDelayMs(1, DEFAULT_RETRY_POLICY, undefined, () => 1)).toBe(1_000);
    expect(computeRetryDelayMs(2, DEFAULT_RETRY_POLICY, undefined, () => 1)).toBe(2_000);
    expect(computeRetryDelayMs(3, DEFAULT_RETRY_POLICY, undefined, () => 1)).toBe(4_000);
    expect(computeRetryDelayMs(4, DEFAULT_RETRY_POLICY, undefined, () => 1)).toBe(8_000);

    // rng = 0.5 produces half of the current exponential cap
    expect(computeRetryDelayMs(1, DEFAULT_RETRY_POLICY, undefined, () => 0.5)).toBe(500);
    expect(computeRetryDelayMs(3, DEFAULT_RETRY_POLICY, undefined, () => 0.5)).toBe(2_000);

    // rng = 0 produces 0ms lower bound
    expect(computeRetryDelayMs(2, DEFAULT_RETRY_POLICY, undefined, () => 0)).toBe(0);

    // High attempt count is bounded by maxDelayMs
    const highCapPolicy: RetryPolicy = {
      maxAttempts: 12,
      initialDelayMs: 1_000,
      maxDelayMs: 60_000,
      backoff: 'exponential',
    };
    expect(computeRetryDelayMs(10, highCapPolicy, undefined, () => 1)).toBe(60_000);
    expect(computeRetryDelayMs(10, highCapPolicy, undefined, () => 0.5)).toBe(30_000);

    // Fixed backoff uses initialDelayMs (capped by maxDelayMs) with full jitter
    const fixedPolicy: RetryPolicy = {
      maxAttempts: 5,
      initialDelayMs: 2_500,
      maxDelayMs: 10_000,
      backoff: 'fixed',
    };
    expect(computeRetryDelayMs(1, fixedPolicy, undefined, () => 1)).toBe(2_500);
    expect(computeRetryDelayMs(4, fixedPolicy, undefined, () => 1)).toBe(2_500);
    expect(computeRetryDelayMs(4, fixedPolicy, undefined, () => 0.5)).toBe(1_250);
  });

  test('honors Retry-After when larger than backoff, capped at maxDelayMs', () => {
    // Retry-After larger than computed backoff wins
    expect(computeRetryDelayMs(1, DEFAULT_RETRY_POLICY, 15_000, () => 0.5)).toBe(15_000);

    // Retry-After smaller than computed backoff does not shorten the backoff
    expect(computeRetryDelayMs(3, DEFAULT_RETRY_POLICY, 1_000, () => 1)).toBe(4_000);

    // Retry-After exceeding maxDelayMs is capped at maxDelayMs
    expect(computeRetryDelayMs(1, DEFAULT_RETRY_POLICY, 120_000, () => 0.5)).toBe(60_000);
  });

  test('returns null/exhausted once attempt >= maxAttempts (default 5)', () => {
    expect(computeRetryDelayMs(5, DEFAULT_RETRY_POLICY, undefined, () => 0.5)).toBeNull();
    expect(computeRetryDelayMs(6, DEFAULT_RETRY_POLICY, 10_000, () => 0.5)).toBeNull();

    // Custom maxAttempts
    const customPolicy: RetryPolicy = {
      maxAttempts: 3,
      initialDelayMs: 500,
      maxDelayMs: 5_000,
      backoff: 'exponential',
    };
    expect(computeRetryDelayMs(2, customPolicy, undefined, () => 1)).toBe(1_000);
    expect(computeRetryDelayMs(3, customPolicy, undefined, () => 1)).toBeNull();
  });
});
