/** The IPC adapter consumes an admitted signaling target, never renderer-selected OS IDs. */
export interface NativeWebRtcFrameTarget {
  sessionId?: string;
  chatSessionId?: string;
  employeeId?: string;
  streamId?: string;
  streamType?: 'desktop' | 'app' | 'browser';
  registeredDeviceId?: string;
  primaryLaptopDeviceId?: string;
  displayId?: number | null;
  windowId?: string;
  appId?: string;
  captureSpeakerAudio?: boolean;
}
export function assertNativeWebRtcFrameTarget(
  payload: NativeWebRtcFrameTarget,
  rtc: { sessionId: string; chatSessionId: string; employeeId?: string; streamId: string;
    target?: Omit<NativeWebRtcFrameTarget, 'sessionId' | 'chatSessionId' | 'employeeId' | 'streamId'> &
      { attachmentOwnerKey?: string; appProcessId?: number } } | null,
  deviceId: string
): number | undefined {
  if (!rtc || !deviceId || !rtc.employeeId ||
      payload.sessionId !== rtc.sessionId || payload.chatSessionId !== rtc.chatSessionId ||
      payload.employeeId !== rtc.employeeId || payload.streamId !== rtc.streamId) {
    throw Error('Exact native WebRTC session required');
  }
  const target = rtc.target;
  const registeredApp = Boolean(target?.registeredDeviceId &&
    target.registeredDeviceId !== deviceId &&
    target.streamType === 'app' && target.primaryLaptopDeviceId === deviceId &&
    target.attachmentOwnerKey && target.appId &&
    Number.isSafeInteger(target.appProcessId) && Number(target.appProcessId) > 0);
  if (!target || (target.registeredDeviceId && target.registeredDeviceId !== deviceId && !registeredApp) ||
      (target.primaryLaptopDeviceId && target.primaryLaptopDeviceId !== deviceId)) {
    throw Error('Local native WebRTC target required');
  }
  for (const key of ['registeredDeviceId', 'primaryLaptopDeviceId', 'streamType',
    'displayId', 'windowId', 'appId', 'captureSpeakerAudio'] as const) {
    const fallback = key === 'captureSpeakerAudio' ? false : key === 'streamType' ? 'desktop' : null;
    if ((payload[key] ?? fallback) !== (target[key] ?? fallback))
      throw Error('Exact native WebRTC capture target required');
  }
  if ((target.streamType ?? 'desktop') === 'desktop') {
    if (!Number.isSafeInteger(target.displayId) || Number(target.displayId) < 1)
      throw Error('Exact native display required');
  } else if (!target.windowId || !/^(?:window:)?[1-9]\d*(?::\d+)?$/.test(target.windowId)) {
    throw Error('Exact native window required');
  }
  return registeredApp ? target.appProcessId : undefined;
}
