import { describe, expect, it } from '@jest/globals';

import {
  MAX_COMPACT_TERMINAL_CONTENT_CHARS,
  MAX_FULL_TERMINAL_CONTENT_CHARS,
  appendTerminalChunk,
  capTerminalContentForVariant,
} from './terminalContentLimits';

describe('terminalContentLimits', () => {
  it('caps compact terminal content to the newest tail', () => {
    const value = 'x'.repeat(MAX_COMPACT_TERMINAL_CONTENT_CHARS + 25);

    expect(capTerminalContentForVariant(value, 'compact')).toBe(
      value.slice(-MAX_COMPACT_TERMINAL_CONTENT_CHARS)
    );
  });

  it('caps full terminal content to the newest tail', () => {
    const value = 'y'.repeat(MAX_FULL_TERMINAL_CONTENT_CHARS + 25);

    expect(capTerminalContentForVariant(value, 'full')).toBe(
      value.slice(-MAX_FULL_TERMINAL_CONTENT_CHARS)
    );
  });

  it('appends terminal chunks while preserving the configured cap', () => {
    const existing = 'a'.repeat(MAX_COMPACT_TERMINAL_CONTENT_CHARS - 5);
    const chunk = 'b'.repeat(25);

    const result = appendTerminalChunk(existing, chunk, 'compact');
    expect(result).toHaveLength(MAX_COMPACT_TERMINAL_CONTENT_CHARS);
    expect(result.endsWith(chunk)).toBe(true);
  });
});
