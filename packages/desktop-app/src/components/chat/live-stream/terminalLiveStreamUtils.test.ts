import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: jest.fn(() => null),
}));
jest.mock('../../shared/SecureMedia', () => ({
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
