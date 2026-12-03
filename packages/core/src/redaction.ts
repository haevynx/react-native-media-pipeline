const REDACTED_VALUE = '[REDACTED]';

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-amz-security-token',
]);

const URL_IN_TEXT_REGEX = /https?:\/\/[^\s"'<>()[\]]+/gi;
const SENSITIVE_HEADER_INLINE_REGEX =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-amz-security-token)\s*:\s*(?:(?:Bearer|Basic|Digest)\s+)?[^\s,;'"<>()[\]]+/gi;
const BEARER_OR_BASIC_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const RELATIVE_QUERY_SECRET_REGEX =
  /(\/[^\s"'<>()[\]?]*)\?[^\s"'<>()[\]]*(?:signature|token|secret|key|auth|credential)[^\s"'<>()[\]]*/gi;

/**
 * Returns a new headers record with sensitive headers replaced by `[REDACTED]`.
 * Matching is case-insensitive and never mutates the input object.
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    result[key] = SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) ? REDACTED_VALUE : value;
  }
  return result;
}

/**
 * Strips query parameters and embedded credentials from a URL so signed URLs
 * (e.g., `?X-Amz-Signature=...`, `?token=...`) are never persisted or logged.
 */
export function redactUrl(rawUrl: string): string {
  if (!rawUrl) {
    return rawUrl;
  }

  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    return parsed.toString();
  } catch {
    const queryIndex = rawUrl.indexOf('?');
    return queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
  }
}

function stripTrailingPunctuation(token: string): { core: string; trailing: string } {
  let end = token.length;
  while (end > 0) {
    const ch = token[end - 1];
    if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?') {
      end -= 1;
    } else {
      break;
    }
  }
  return {
    core: token.slice(0, end),
    trailing: token.slice(end),
  };
}

/**
 * Redacts URL query strings, embedded credentials, Bearer/Basic tokens, and
 * sensitive header values from free-form error messages.
 */
export function redactErrorMessage(message: string): string {
  if (!message) {
    return message;
  }

  let sanitized = message.replace(URL_IN_TEXT_REGEX, (match) => {
    const { core, trailing } = stripTrailingPunctuation(match);
    return `${redactUrl(core)}${trailing}`;
  });

  sanitized = sanitized.replace(SENSITIVE_HEADER_INLINE_REGEX, (_match, headerName: string) => {
    return `${headerName}: ${REDACTED_VALUE}`;
  });

  sanitized = sanitized.replace(BEARER_OR_BASIC_REGEX, (_match, scheme: string) => {
    return `${scheme} ${REDACTED_VALUE}`;
  });

  sanitized = sanitized.replace(RELATIVE_QUERY_SECRET_REGEX, (_match, pathPart: string) => {
    return pathPart;
  });

  return sanitized;
}
