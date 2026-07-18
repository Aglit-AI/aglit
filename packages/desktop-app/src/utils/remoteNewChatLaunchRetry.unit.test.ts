import { getRemoteNewChatLaunchRetryDelay } from './remoteNewChatLaunchRetry';

describe('getRemoteNewChatLaunchRetryDelay', () => {
  it('backs off bounded retries after transient launch failures', () => {
    expect(getRemoteNewChatLaunchRetryDelay(1)).toBe(500);
    expect(getRemoteNewChatLaunchRetryDelay(2)).toBe(1_500);
    expect(getRemoteNewChatLaunchRetryDelay(3)).toBe(5_000);
    expect(getRemoteNewChatLaunchRetryDelay(4)).toBeNull();
  });

  it('normalizes invalid attempt counts to the first retry', () => {
    expect(getRemoteNewChatLaunchRetryDelay(0)).toBe(500);
    expect(getRemoteNewChatLaunchRetryDelay(Number.NaN)).toBe(500);
  });
});