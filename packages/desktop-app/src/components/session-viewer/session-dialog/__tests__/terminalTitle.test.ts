import { resolveTerminalTitle } from '../terminalTitle';

describe('resolveTerminalTitle', () => {
  it('prefers the persisted snapshot title', () => {
    expect(resolveTerminalTitle('Terminal #7', 'terminal-abc', 'terminal-xyz')).toBe('Terminal #7');
  });

  it('falls back to canonical suffix when no persisted title exists', () => {
    expect(resolveTerminalTitle('', 'terminal-xyz', null)).toBe('terminal-xyz');
  });

  it('falls back to metadata stream id when suffix is missing', () => {
    expect(resolveTerminalTitle(undefined, null, 'terminal-123')).toBe('terminal-123');
  });

  it('defaults to "Terminal" when no metadata is available', () => {
    expect(resolveTerminalTitle(undefined, null, null)).toBe('Terminal');
  });
});
