import { isDeviceLatestFrameRequest } from './deviceLatestFrame';

describe('isDeviceLatestFrameRequest', () => {
  it('recognizes both cached desktop thumbnail routes', () => {
    expect(
      isDeviceLatestFrameRequest(
        '/remote-access/api/session-assets/root-agent/device-latest-frame/desktop/latest.png?deviceId=demo'
      )
    ).toBe(true);
    expect(
      isDeviceLatestFrameRequest(
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent'
      )
    ).toBe(true);
    expect(isDeviceLatestFrameRequest('/session-assets/root-agent/private/frame.png')).toBe(false);
  });
});