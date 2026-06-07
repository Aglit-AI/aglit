import { describe, expect, it } from '@jest/globals';

import {
  hasVisibleTerminalText,
  isPromptLikeTerminalLine,
  stripTerminalFormatting,
  stripTerminalFormattingPreserveLayout,
} from './terminalTextUtils';

describe('terminalTextUtils', () => {
  it('strips ANSI formatting before checking visibility', () => {
    expect(stripTerminalFormatting('\u001b[32mhello\u001b[0m')).toBe('hello');
    expect(hasVisibleTerminalText('\u001b[32mhello\u001b[0m')).toBe(true);
  });

  it('strips terminal formatting while preserving preview layout', () => {
    expect(stripTerminalFormattingPreserveLayout('\u001b[32mhello\u001b[0m\tthere\r\nnext')).toBe(
      'hello\tthere\r\nnext'
    );
  });

  it('detects common shell prompt lines', () => {
    expect(isPromptLikeTerminalLine('$ ')).toBe(true);
    expect(isPromptLikeTerminalLine('(base) allen@macbook ~/Projects/aglit-ai % ')).toBe(true);
    expect(isPromptLikeTerminalLine('PS C:\\Users\\allen\\Projects\\aglit-ai> ')).toBe(true);
  });

  it('does not misclassify regular output as a prompt', () => {
    expect(isPromptLikeTerminalLine('build completed successfully')).toBe(false);
    expect(isPromptLikeTerminalLine('<div>')).toBe(false);
    expect(isPromptLikeTerminalLine('error: expected > token')).toBe(false);
  });
});
