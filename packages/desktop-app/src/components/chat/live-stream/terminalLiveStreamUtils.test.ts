import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: jest.fn(() => null),
  fetchTextWithSignedHeaders: jest.fn(),
}));

import { getLatestPreviewLine } from './terminalLiveStreamUtils';

describe('terminalLiveStreamUtils', () => {
  it('skips a trailing shell prompt when choosing the latest preview line', () => {
    expect(getLatestPreviewLine('npm test\nPASS src/example.test.ts\n$ ')).toBe(
      'PASS src/example.test.ts'
    );
  });

  it('returns the only visible line when no prior output exists', () => {
    expect(getLatestPreviewLine('$ ')).toBe('$');
  });
});
