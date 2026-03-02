const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const UNIX_PATH_PATTERN = /(^|[\s"'`])(\/(?:Users|home|var|private|tmp|etc)\/[^\s"'`]+)/g;
const WINDOWS_PATH_PATTERN = /\b([A-Za-z]:\\(?:[^\\\s"'`]+\\)*[^\\\s"'`]+)\b/g;
const FILENAME_PATTERN = /\b([A-Za-z0-9_-][A-Za-z0-9._-]{0,200})\.([A-Za-z0-9]{1,10})\b/g;
const CREDENTIAL_PATTERN =
  /\b(api[_-]?key|token|secret|password|authorization|cookie)\b\s*[:=]\s*[^\s,;]+/gi;

const SENSITIVE_KEY_PATTERN = /(email|path|file|filename|token|secret|password|api.?key|cookie)/i;
// Temporary debugging override: disable telemetry redaction.
const LOG_REDACTION_ENABLED = false;

const MAX_DEPTH = 4;
const KNOWN_FILE_TYPES = new Set([
  'txt',
  'md',
  'pdf',
  'doc',
  'docx',
  'csv',
  'tsv',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'json',
  'yaml',
  'yml',
  'xml',
  'log',
  'env',
  'sql',
  'py',
  'js',
  'jsx',
  'ts',
  'tsx',
  'go',
  'rs',
  'c',
  'cpp',
  'h',
  'hpp',
  'java',
  'swift',
  'kt',
  'rb',
  'php',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'html',
  'css',
  'scss',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'heic',
  'bmp',
  'tiff',
  'mp3',
  'wav',
  'm4a',
  'ogg',
  'mp4',
  'mov',
  'mkv',
  'avi',
  'zip',
  'gz',
  'tgz',
  'tar',
  '7z',
  'rar',
  'dmg',
  'pkg',
  'exe',
  'msi',
  'apk',
  'ipa',
]);

const toFileTypeRedaction = (fileLikeValue: string): string => {
  const withoutQuery = fileLikeValue.split(/[?#]/, 1)[0];
  const leaf = withoutQuery.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const extensionMatch = leaf.match(/\.([A-Za-z0-9]{1,10})$/);
  if (!extensionMatch) {
    return '[redacted:filetype:unknown]';
  }
  const fileType = extensionMatch[1].toLowerCase();
  return `[redacted:filetype:${fileType}]`;
};

const sanitizeString = (value: string): string =>
  value
    .replace(EMAIL_PATTERN, '[redacted:email]')
    .replace(UUID_PATTERN, '[redacted:id]')
    .replace(
      UNIX_PATH_PATTERN,
      (_match: string, prefix: string, pathValue: string) =>
        `${prefix}${toFileTypeRedaction(pathValue)}`
    )
    .replace(WINDOWS_PATH_PATTERN, (_match: string, pathValue: string) =>
      toFileTypeRedaction(pathValue)
    )
    .replace(FILENAME_PATTERN, (match: string, _name: string, extension: string) => {
      const fileType = extension.toLowerCase();
      if (!KNOWN_FILE_TYPES.has(fileType)) {
        return match;
      }
      return `[redacted:filetype:${fileType}]`;
    })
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
