/// <reference types="jest" />
/**
 * terminalTitle.test.ts
 *
 * Unit tests for terminal title resolution.
 */

import { resolveTerminalTitle } from './terminalTitle';

describe('resolveTerminalTitle', () => {
  it('prefers the persisted snapshot title', () => {
    expect(resolveTerminalTitle('Terminal #7', 'terminal-abc', 'terminal-xyz')).toBe('Terminal #7');
  });

  it('trims whitespace and still honors persisted titles', () => {
    expect(resolveTerminalTitle('   Terminal #9   ', 'terminal-xyz', 'terminal-123')).toBe(
      'Terminal #9'
    );
  });

  it('falls back to canonical suffix when no persisted title exists', () => {
    expect(resolveTerminalTitle('', 'terminal-xyz', null)).toBe('terminal-xyz');
  });

  it('falls back to metadata even when suffix is whitespace', () => {
    expect(resolveTerminalTitle('', '   ', ' terminal-999 ')).toBe('terminal-999');
  });

  it('falls back to metadata stream id when suffix is missing', () => {
    expect(resolveTerminalTitle(undefined, null, 'terminal-123')).toBe('terminal-123');
  });

  it('defaults to "Terminal" when no metadata is available', () => {
    expect(resolveTerminalTitle(undefined, null, null)).toBe('Terminal');
  });
});
