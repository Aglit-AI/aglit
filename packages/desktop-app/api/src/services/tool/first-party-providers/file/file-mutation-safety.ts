import { createHash } from 'crypto';

const DESTRUCTIVE_GUARD_MIN_BYTES = 4 * 1024;
const DESTRUCTIVE_GUARD_RATIO = 0.5;
const MUTATION_PREVIEW_MAX_BYTES = 8 * 1024;

export const textSha256 = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex');

export const textLineCount = (content: string): number => {
  if (content.length === 0) return 0;
  const normalized = content.replace(/\r\n/g, '\n');
  const physicalLines = normalized.split('\n').length;
  return normalized.endsWith('\n') ? physicalLines - 1 : physicalLines;
};

export const createBoundedMutationPreview = (
  content: string,
  maxBytes = MUTATION_PREVIEW_MAX_BYTES
): { content: string; isPartial: boolean; totalBytes: number; returnedBytes: number } => {
  const totalBytes = Buffer.byteLength(content, 'utf8');
  if (totalBytes <= maxBytes) {
    return { content, isPartial: false, totalBytes, returnedBytes: totalBytes };
  }

  const marker = `\n[Preview bounded at ${maxBytes} bytes; read the resulting file in pages for complete content.]`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  const prefixBudget = Math.max(0, maxBytes - markerBytes);
  let prefix = Buffer.from(content, 'utf8').subarray(0, prefixBudget).toString('utf8');
  if (prefix.endsWith('\uFFFD')) {
    prefix = prefix.slice(0, -1);
  }
  const previewContent = `${prefix}${marker}`;
  return {
    content: previewContent,
    isPartial: true,
    totalBytes,
    returnedBytes: Buffer.byteLength(previewContent, 'utf8'),
  };
};

export const isDestructiveTextReduction = (before: string, after: string): boolean => {
  const beforeBytes = Buffer.byteLength(before, 'utf8');
  if (beforeBytes < DESTRUCTIVE_GUARD_MIN_BYTES) return false;
  const afterBytes = Buffer.byteLength(after, 'utf8');
  return (
    afterBytes < beforeBytes * DESTRUCTIVE_GUARD_RATIO ||
    textLineCount(after) < textLineCount(before) * DESTRUCTIVE_GUARD_RATIO
  );
};

export const assertExpectedCurrentText = (options: {
  currentContent: string;
  expectedSha256?: unknown;
  expectedLineCount?: unknown;
  requireLineCount?: boolean;
  operation: string;
}): void => {
  const expectedSha256 =
    typeof options.expectedSha256 === 'string' ? options.expectedSha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error(
      `${options.operation} requires expected_current_sha256 for optimistic concurrency safety.`
    );
  }
  const actualSha256 = textSha256(options.currentContent);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `${options.operation} rejected because the file changed after it was read (SHA-256 mismatch). Read it again and retry with a targeted patch.`
    );
  }
  if (options.requireLineCount) {
    if (
      typeof options.expectedLineCount !== 'number' ||
      !Number.isInteger(options.expectedLineCount) ||
      options.expectedLineCount < 0
    ) {
      throw new Error(`${options.operation} requires expected_current_line_count.`);
    }
    const actualLineCount = textLineCount(options.currentContent);
    if (actualLineCount !== options.expectedLineCount) {
      throw new Error(
        `${options.operation} rejected because the file line count changed (expected ${options.expectedLineCount}, found ${actualLineCount}).`
      );
    }
  }
};

export const assertTargetTextHash = (targetContent: string, expectedSha256: unknown): void => {
  const expected = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Destructive revert requires target_sha256 for the complete selected version.');
  }
  if (textSha256(targetContent) !== expected) {
    throw new Error(
      'Destructive revert rejected because target_content does not match target_sha256. Re-open the complete version and retry.'
    );
  }
};

export const assertWrittenTextMatches = (actualContent: string, expectedContent: string): void => {
  if (textSha256(actualContent) !== textSha256(expectedContent)) {
    throw new Error('File verification failed after write; restored backup is required.');
  }
};
