import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/components/shared/SecureMedia', () => ({
  buildSessionAssetUrl: jest.fn(() => null),
  resolveSessionAssetSrc: jest.fn(() => null),
  resolveScopedSecureMediaUrl: jest.fn(() => null),
  fetchTextWithSignedHeaders: jest.fn(),
}));

import { fetchTextWithSignedHeaders, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import {
  getLatestPreviewLine,
  loadTerminalContent,
  terminalContentCache,
} from './terminalLiveStreamUtils';

describe('terminalLiveStreamUtils', () => {
  beforeEach(() => {
    terminalContentCache.clear();
    jest.clearAllMocks();
  });

  it('skips a trailing shell prompt when choosing the latest preview line', () => {
    expect(getLatestPreviewLine('npm test\nPASS src/example.test.ts\n$ ')).toBe(
      'PASS src/example.test.ts'
    );
  });

  it('returns the only visible line when no prior output exists', () => {
    expect(getLatestPreviewLine('$ ')).toBe('$');
  });

  it('quietly skips unresolved terminal asset URLs without caching an empty result', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(loadTerminalContent('/not-a-session-asset.ansi')).resolves.toBe('');

    expect(fetchTextWithSignedHeaders).not.toHaveBeenCalled();
    expect(terminalContentCache.has('/not-a-session-asset.ansi')).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('does not warn by default when a terminal asset fetch fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.mocked(resolveSessionAssetSrc).mockReturnValue('/session-assets/sessions/a/terminal-assets/x.ansi');
    jest.mocked(fetchTextWithSignedHeaders).mockRejectedValue(new Error('received HTML'));

    await expect(loadTerminalContent('/session-assets/sessions/a/terminal-assets/x.ansi')).resolves.toBe(
      ''
    );

    expect(terminalContentCache.has('/session-assets/sessions/a/terminal-assets/x.ansi')).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });
});
