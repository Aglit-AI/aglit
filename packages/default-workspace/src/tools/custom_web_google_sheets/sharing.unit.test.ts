import { resolveSheetShareType } from './sharing';

describe('Google Sheets sharing type', () => {
  it('shares with a named requester by default', () => {
    expect(resolveSheetShareType(undefined, 'requester@example.com')).toBe('user');
  });

  it('requires an explicit choice before anyone-readable sharing', () => {
    expect(() => resolveSheetShareType(undefined, '')).toThrow('emailAddress or an explicit');
    expect(() => resolveSheetShareType('publik', '')).toThrow('valid sharing type');
    expect(resolveSheetShareType('anyone', '')).toBe('anyone');
  });
});
