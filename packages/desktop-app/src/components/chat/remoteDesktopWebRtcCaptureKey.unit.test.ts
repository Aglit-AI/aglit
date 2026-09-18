import { buildWebRtcCaptureTargetKey } from './remoteDesktopWebRtcCaptureKey';

it('reuses phone capture across WebRTC sessions', () => {
  const phone = {
    registeredDeviceId: 'device-agle-iphone',
    workspaceId: 'workspace-1',
    primaryLaptopDeviceId: 'laptop-1',
    streamId: 'stream-1',
  };
  expect(buildWebRtcCaptureTargetKey({ ...phone, streamType: 'desktop' })).toBe(
    buildWebRtcCaptureTargetKey({ ...phone, streamType: 'desktop' })
  );
  expect(buildWebRtcCaptureTargetKey(phone)).toContain('device-agle-iphone');
  expect(buildWebRtcCaptureTargetKey(phone)).not.toContain('rtc-session');
});

it('keeps laptop display capture distinct from a phone', () => {
  const laptop = buildWebRtcCaptureTargetKey({
    streamType: 'desktop',
    displayId: 1,
    streamId: 'display-1',
  });
  const phone = buildWebRtcCaptureTargetKey({
    registeredDeviceId: 'device-agle-iphone',
    workspaceId: 'workspace-1',
    primaryLaptopDeviceId: 'laptop-1',
  });
  expect(laptop).not.toBe(phone);
});
