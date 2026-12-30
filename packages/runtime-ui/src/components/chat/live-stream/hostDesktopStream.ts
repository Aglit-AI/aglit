import type { LiveStream } from '@aglit-ai/types';

/** Open the owning computer, retaining the clicked target only for the focus action. */
export function desktopStreamForTarget(target: Pick<LiveStream, 'sessionId' | 'employeeId'>, desktop?: LiveStream | null): LiveStream {
  if (isHostDesktopStream(desktop) && desktop.sessionId === target.sessionId &&
      desktop.employeeId === target.employeeId) return { ...desktop, status: 'running', displayId: desktop.displayId ?? 1 };
  return {
    streamId: 'initial-desktop', appId: 'desktop', appName: 'Desktop',
    windowId: 'display:1', windowName: 'Desktop', type: 'desktop', displayId: 1,
    sessionId: target.sessionId, employeeId: target.employeeId,
    timestamp: Date.now(), status: 'running', frames: [], annotations: [],
  };
}

/** Registered peripherals share the desktop transport, but never replace the host desktop. */
export function isHostDesktopStream(stream: LiveStream | null | undefined): stream is LiveStream {
  return Boolean(stream && !stream.registeredDeviceId &&
    (stream.appId === 'desktop' || stream.type === 'desktop' || stream.streamId === 'display-1'));
}
