import { describe, expect, it } from '@jest/globals';

import {
  hasVisibleTerminalText,
  isPromptLikeTerminalLine,
  sanitizeTerminalContentForDisplay,
  stripTerminalFormatting,
} from './terminalTextUtils';

describe('terminalTextUtils', () => {
  it('strips ANSI formatting before checking visibility', () => {
    expect(stripTerminalFormatting('\u001b[32mhello\u001b[0m')).toBe('hello');
    expect(hasVisibleTerminalText('\u001b[32mhello\u001b[0m')).toBe(true);
  });

  it('removes internal Aglit query marker lines from display text', () => {
    const content = [
      'before',
      '__AGLIT_QUERY_abc123_START__',
      'visible output',
      '__AGLIT_QUERY_abc123_END__:42',
      'after',
    ].join('\n');

    expect(sanitizeTerminalContentForDisplay(content)).toBe('before\nvisible output\nafter');
  });

  it('removes leaked literal terminal escape sequences before display', () => {
    expect(
      sanitizeTerminalContentForDisplay('ready \\u001b[32mgreen\\u001b[0m done')
    ).toBe('ready green done');
    expect(
      sanitizeTerminalContentForDisplay(
        'before\n\\u001b]1337;__AGLIT_QUERY_abc_START__\\u0007\nafter'
      )
    ).toBe('before\nafter');
  });

  it('does not treat query marker-only chunks as visible output', () => {
    expect(hasVisibleTerminalText('__AGLIT_QUERY_abc123_START__\n')).toBe(false);
    expect(hasVisibleTerminalText('\\u001b]1337;__AGLIT_QUERY_abc123_END__\\u0007')).toBe(false);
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
