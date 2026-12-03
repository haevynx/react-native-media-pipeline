import type { RetryPolicy } from './types';

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  initialDelayMs: 1_000,
  maxDelayMs: 60_000,
  backoff: 'exponential',
};

function clampUnitInterval(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * Returns `true` when the completed attempt count has reached or exceeded `policy.maxAttempts`.
 */
export function isRetryExhausted(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
): boolean {
  return policy.maxAttempts <= 0 || attempt >= policy.maxAttempts;
}

/**
 * Computes the next retry delay in milliseconds using full jitter bounded by `policy.maxDelayMs`.
 *
 * - Returns `null` once `attempt >= policy.maxAttempts` (retries exhausted).
 * - Honors `retryAfterMs` when it exceeds the jittered backoff delay, still capped at `policy.maxDelayMs`.
 * - Accepts an injectable `rng` returning a number in `[0, 1]` for deterministic unit tests.
 */
export function computeRetryDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  retryAfterMs?: number,
  rng: () => number = Math.random,
): number | null {
  if (isRetryExhausted(attempt, policy)) {
    return null;
  }

  const maxDelayMs = Math.max(0, policy.maxDelayMs);
  const initialDelayMs = Math.max(0, policy.initialDelayMs);

  let baseCapMs: number;
  if (policy.backoff === 'fixed') {
    baseCapMs = Math.min(maxDelayMs, initialDelayMs);
  } else {
    const exponent = Math.max(0, attempt - 1);
    const rawBackoffMs = initialDelayMs * 2 ** exponent;
    baseCapMs = Number.isFinite(rawBackoffMs) ? Math.min(maxDelayMs, rawBackoffMs) : maxDelayMs;
  }

  const jitterFactor = clampUnitInterval(rng());
  const jitteredDelayMs = Math.floor(jitterFactor * baseCapMs);

  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const boundedRetryAfterMs = Math.min(maxDelayMs, Math.floor(retryAfterMs));
    return Math.max(jitteredDelayMs, boundedRetryAfterMs);
  }

  return jitteredDelayMs;
}
