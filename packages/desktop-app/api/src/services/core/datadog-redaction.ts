const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const UNIX_PATH_PATTERN = /(?:^|[\s"'`])\/(?:Users|home|var|private|tmp|etc)\/[^\s"'`]+/g;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:\\(?:[^\\\s"'`]+\\)*[^\\\s"'`]+/g;
const CREDENTIAL_PATTERN =
  /\b(api[_-]?key|token|secret|password|authorization|cookie)\b\s*[:=]\s*[^\s,;]+/gi;
const SENSITIVE_KEY_PATTERN = /(email|path|file|filename|token|secret|password|api.?key|cookie)/i;
const MAX_DEPTH = 4;
// Temporary debugging override: disable telemetry redaction.
const LOG_REDACTION_ENABLED = false;

const sanitizeString = (value: string): string =>
  value
    .replace(EMAIL_PATTERN, '[redacted:email]')
    .replace(UUID_PATTERN, '[redacted:id]')
    .replace(UNIX_PATH_PATTERN, ' [redacted:path]')
    .replace(WINDOWS_PATH_PATTERN, '[redacted:path]')
    .replace(CREDENTIAL_PATTERN, '$1=[redacted]');

const redactValue = (value: unknown, depth = 0): unknown => {
  if (depth > MAX_DEPTH) {
    return '[redacted:max-depth]';
  }
  if (typeof value === 'string') {
    return sanitizeString(value);
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(entry => redactValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const input = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = '[redacted]';
        continue;
      }
      output[key] = redactValue(entry, depth + 1);
    }
    return output;
  }
  return '[redacted:unsupported]';
};

export const redactDatadogText = (value: string): string =>
  LOG_REDACTION_ENABLED ? sanitizeString(value) : value;

export const redactDatadogAttributes = (
  attributes: Record<string, unknown> | undefined
): Record<string, unknown> | undefined => {
  if (!attributes) {
    return undefined;
  }
  if (!LOG_REDACTION_ENABLED) {
    return attributes;
  }
  const redacted = redactValue(attributes);
  return typeof redacted === 'object' && redacted !== null
    ? (redacted as Record<string, unknown>)
    : undefined;
};

export const redactDatadogTag = (tag: string): string => {
  if (!LOG_REDACTION_ENABLED) {
    return tag;
  }
  const separator = tag.indexOf(':');
  if (separator === -1) {
    return redactDatadogText(tag);
  }
  const key = tag.slice(0, separator);
  const value = tag.slice(separator + 1);
  return `${key}:${redactDatadogText(value)}`;
};
