import {
  formatRemoteDesktopConnectedAccountsWarning,
  uniqueRemoteDesktopViewerEmails,
} from './remoteDesktopConnectedAccounts';

describe('remote desktop connected accounts', () => {
  it('dedupes emails case-insensitively and ignores invalid values', () => {
    expect(
      uniqueRemoteDesktopViewerEmails([
        'Allen@aglit.ai',
        'allen@aglit.ai',
        'maya@aglit.ai',
        'not-an-email',
        12,
        '',
      ])
    ).toEqual(['Allen@aglit.ai', 'maya@aglit.ai']);
  });

  it('hides the warning when only one account is connected', () => {
    expect(formatRemoteDesktopConnectedAccountsWarning(['allen@aglit.ai'])).toBeNull();
    expect(formatRemoteDesktopConnectedAccountsWarning(['allen@aglit.ai', 'Allen@aglit.ai'])).toBe(
      null
    );
  });

  it('lists every connected account when more than one is present', () => {
    expect(
      formatRemoteDesktopConnectedAccountsWarning(['maya@aglit.ai', 'allen@aglit.ai'])
    ).toBe('Multiple accounts are connected: allen@aglit.ai, maya@aglit.ai');
  });
});
