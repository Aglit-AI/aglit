import type { LiveStream } from '@aglit-ai/types';

/** Registered peripherals share the desktop transport, but never replace the host desktop. */
export function isHostDesktopStream(stream: LiveStream | null | undefined): stream is LiveStream {
  return Boolean(stream && !stream.registeredDeviceId &&
    (stream.appId === 'desktop' || stream.type === 'desktop' || stream.streamId === 'display-1'));
}
