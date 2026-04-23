import { pickScriptableTab } from './google-login-auto';

describe('google-login-auto tab selection', () => {
  it('prefers a provider-host tab over an unrelated active tab when the original tab is gone', () => {
    const next = pickScriptableTab(
      [
        {
          id: 10,
          url: 'https://accounts.google.com/signin/v2/challenge',
          active: true,
          windowId: '1',
        },
        {
          id: 11,
          url: 'https://chatgpt.com/c/abc123',
          active: false,
          windowId: '1',
        },
      ],
      { tabId: 99, windowId: '1' },
      'https://chatgpt.com/'
    );

    expect(next).toEqual({ tabId: 11, windowId: '1' });
  });

  it('does not drift to an unrelated tab when a preferred host is not present', () => {
    const next = pickScriptableTab(
      [
        {
          id: 10,
          url: 'https://accounts.google.com/signin/v2/challenge',
          active: true,
          windowId: '1',
        },
      ],
      { tabId: 99, windowId: '1' },
      'https://chatgpt.com/'
    );

    expect(next).toEqual({ tabId: 99, windowId: '1' });
  });
});
