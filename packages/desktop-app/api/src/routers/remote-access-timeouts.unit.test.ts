import { buildDesktopLiveStreamStartTimeoutResult } from './remote-access-timeouts';

describe('remote access timeout helpers', () => {
  it('builds a failure result for desktop live stream start timeouts', () => {
    expect(buildDesktopLiveStreamStartTimeoutResult()).toEqual({
      success: false,
      message: 'Timed out starting desktop live stream',
    });
  });
});
