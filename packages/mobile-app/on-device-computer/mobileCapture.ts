import { NativeModules, Platform } from 'react-native';
import { MediaStream } from 'react-native-webrtc';

type CaptureMode = 'app' | 'diagnostic' | 'view-render';
type StreamInfo = Extract<ConstructorParameters<typeof MediaStream>[0], { streamId: string }> & {
  source: CaptureMode;
};
type CaptureModule = {
  linked: boolean;
  simulator: boolean;
  diagnosticAvailable: boolean;
  viewRenderAvailable: boolean;
  start(mode: 'app' | 'diagnostic'): Promise<StreamInfo>;
  startViewCapture(viewTag: number): Promise<StreamInfo>;
  stop(streamId: string): Promise<void>;
};

const native = NativeModules.MobileComputerCaptureModule as CaptureModule | undefined;

export const mobileCaptureCapabilities = {
  app: Platform.OS === 'ios' && Boolean(native?.linked) && !native?.simulator,
  diagnostic: Platform.OS === 'ios' && Boolean(native?.diagnosticAvailable),
  'view-render': Platform.OS === 'ios' && Boolean(native?.viewRenderAvailable),
};

/** Caller owns foreground mini-computer/viewer consent and the peer connection.
 * Diagnostic video is explicit and never substitutes for app capture.
 */
export async function startMobileComputerCapture(mode: CaptureMode = 'app', viewTag?: number) {
  if (!native || !mobileCaptureCapabilities[mode]) {
    throw new Error(mode === 'view-render'
      ? 'Desktop view rendering requires a native iOS build with WebRTC.'
      : mode === 'app'
      ? 'Live app capture requires a native build on a physical iPhone.'
      : 'Diagnostic video requires a debug iOS simulator build.');
  }
  if (mode === 'view-render' && (!Number.isSafeInteger(viewTag) || (viewTag ?? 0) <= 0)) {
    throw new Error('View rendering requires an owned, laid-out native desktop view tag.');
  }
  const info = mode === 'view-render' ? await native.startViewCapture(viewTag!) : await native.start(mode);
  const stream = new MediaStream(info);
  let stopped = false;
  return {
    source: info.source,
    stream,
    async stop() {
      if (stopped) return;
      stopped = true;
      try { await native.stop(info.streamId); } finally { stream.release(); }
    },
  };
}

/** Real scoped UIView/WebKit pixels at bounded frame rate, including on simulator.
 * This is an app view-render stream; video/protected WebKit layers may be absent.
 */
export function startMobileDesktopViewCapture(viewTag: number) {
  return startMobileComputerCapture('view-render', viewTag);
}
