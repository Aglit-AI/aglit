import { createHash } from 'crypto';

const DESTRUCTIVE_GUARD_MIN_BYTES = 4 * 1024;
const DESTRUCTIVE_GUARD_RATIO = 0.5;

export const textSha256 = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex');

export const textLineCount = (content: string): number => {
  if (content.length === 0) return 0;
  return content.replace(/\r\n/g, '\n').split('\n').length;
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
