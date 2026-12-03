import { describe, expect, test } from 'vitest';
import { isRetryableError, MediaPipelineError, normalizeError, parseRetryAfterMs } from '../errors';
import { redactErrorMessage, redactHeaders, redactUrl } from '../redaction';

describe('errors and retry classification', () => {
  test('classifies 429 and 5xx as retryable, 400/401/403/FILE_NOT_FOUND as non-retryable', () => {
    const rateLimited = normalizeError({ httpStatus: 429, message: 'Too Many Requests' });
    expect(rateLimited).toBeInstanceOf(MediaPipelineError);
    expect(rateLimited.code).toBe('RATE_LIMITED');
    expect(rateLimited.httpStatus).toBe(429);
    expect(isRetryableError(rateLimited)).toBe(true);

    const serverError = normalizeError({ httpStatus: 503, message: 'Service Unavailable' });
    expect(serverError.code).toBe('HTTP_ERROR');
    expect(serverError.httpStatus).toBe(503);
    expect(isRetryableError(serverError)).toBe(true);

    const requestTimeout = normalizeError({ httpStatus: 408, message: 'Request Timeout' });
    expect(requestTimeout.code).toBe('HTTP_ERROR');
    expect(isRetryableError(requestTimeout)).toBe(true);

    const badRequest = normalizeError({ httpStatus: 400, message: 'Bad Request' });
    expect(badRequest.code).toBe('HTTP_ERROR');
    expect(isRetryableError(badRequest)).toBe(false);

    const unauthorized = normalizeError({ httpStatus: 401, message: 'Unauthorized' });
    expect(unauthorized.code).toBe('AUTHENTICATION_FAILED');
    expect(isRetryableError(unauthorized)).toBe(false);

    const forbidden = normalizeError({ httpStatus: 403, message: 'Forbidden' });
    expect(forbidden.code).toBe('AUTHENTICATION_FAILED');
    expect(isRetryableError(forbidden)).toBe(false);

    const fileNotFound = new MediaPipelineError({
      code: 'FILE_NOT_FOUND',
      message: 'Source file missing',
    });
    expect(fileNotFound.code).toBe('FILE_NOT_FOUND');
    expect(isRetryableError(fileNotFound)).toBe(false);

    const networkUnavailable = new MediaPipelineError({
      code: 'NETWORK_UNAVAILABLE',
      message: 'Offline',
    });
    expect(isRetryableError(networkUnavailable)).toBe(true);

    const networkTimeout = new MediaPipelineError({
      code: 'NETWORK_TIMEOUT',
      message: 'Timed out',
    });
    expect(isRetryableError(networkTimeout)).toBe(true);
  });

  test('parses numeric and HTTP-date Retry-After headers into milliseconds', () => {
    expect(parseRetryAfterMs('120')).toBe(120_000);
    expect(parseRetryAfterMs(' 0 ')).toBe(0);

    const nowMs = Date.UTC(2026, 9, 21, 7, 27, 0);
    const httpDate = 'Wed, 21 Oct 2026 07:28:00 GMT';
    expect(parseRetryAfterMs(httpDate, nowMs)).toBe(60_000);

    // Past HTTP-date clamps to 0
    const pastDate = 'Wed, 21 Oct 2026 07:26:00 GMT';
    expect(parseRetryAfterMs(pastDate, nowMs)).toBe(0);

    // Invalid / missing values return undefined
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    expect(parseRetryAfterMs('')).toBeUndefined();
    expect(parseRetryAfterMs('-5')).toBeUndefined();
    expect(parseRetryAfterMs('not-a-date')).toBeUndefined();
  });

  test('normalizes Error instances and extracts Retry-After from error-like objects', () => {
    const err = new Error(
      'Upload failed for https://s3.example.com/obj?X-Amz-Signature=supersecret',
    );
    const normalized = normalizeError(err);
    expect(normalized).toBeInstanceOf(MediaPipelineError);
    expect(normalized.code).toBe('UNKNOWN');
    expect(normalized.message).not.toContain('supersecret');
    expect(normalized.message).toContain('https://s3.example.com/obj');
    expect(normalized.cause).toBe(err);

    const withRetryAfter = normalizeError({
      httpStatus: 429,
      message: 'Slow down',
      retryAfter: '15',
    });
    expect(withRetryAfter.retryAfterMs).toBe(15_000);
  });
});

describe('redaction', () => {
  test('redacts Authorization, Cookie, Set-Cookie, X-Api-Key case-insensitively', () => {
    const input = {
      authorization: 'Bearer secret-jwt',
      'X-API-KEY': 'sk-live-123',
      Cookie: 'session=abc',
      'set-cookie': 'session=xyz; HttpOnly',
      'Content-Type': 'application/json',
      ETag: '"abc123"',
    };

    const redacted = redactHeaders(input);

    expect(redacted).toEqual({
      authorization: '[REDACTED]',
      'X-API-KEY': '[REDACTED]',
      Cookie: '[REDACTED]',
      'set-cookie': '[REDACTED]',
      'Content-Type': 'application/json',
      ETag: '"abc123"',
    });
    // Does not mutate original object
    expect(input.authorization).toBe('Bearer secret-jwt');
  });

  test('strips query params like ?X-Amz-Signature=secret from URLs and error messages', () => {
    const presigned =
      'https://bucket.s3.amazonaws.com/uploads/photo.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=secret123&token=abc';
    expect(redactUrl(presigned)).toBe('https://bucket.s3.amazonaws.com/uploads/photo.jpg');

    const withCreds = 'https://user:pass@api.example.com/upload?token=xyz';
    expect(redactUrl(withCreds)).toBe('https://api.example.com/upload');

    const relativeUrl = '/v1/upload?token=secret';
    expect(redactUrl(relativeUrl)).toBe('/v1/upload');

    const msg =
      'PUT https://bucket.s3.amazonaws.com/photo.jpg?X-Amz-Signature=secret123 failed with Authorization: Bearer my-jwt-token';
    const redactedMsg = redactErrorMessage(msg);
    expect(redactedMsg).not.toContain('secret123');
    expect(redactedMsg).not.toContain('X-Amz-Signature');
    expect(redactedMsg).not.toContain('my-jwt-token');
    expect(redactedMsg).toContain('https://bucket.s3.amazonaws.com/photo.jpg');
    expect(redactedMsg).toContain('[REDACTED]');
  });
});
