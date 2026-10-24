import { NativeModules, Platform } from 'react-native';
import { MediaStream } from 'react-native-webrtc';

type CaptureMode = 'app' | 'diagnostic';
type StreamInfo = Extract<ConstructorParameters<typeof MediaStream>[0], { streamId: string }> & {
  source: CaptureMode;
};
type CaptureModule = {
  linked: boolean;
  simulator: boolean;
  diagnosticAvailable: boolean;
  start(mode: CaptureMode): Promise<StreamInfo>;
  stop(streamId: string): Promise<void>;
};

const native = NativeModules.MobileComputerCaptureModule as CaptureModule | undefined;

export const mobileCaptureCapabilities = {
  app: Platform.OS === 'ios' && Boolean(native?.linked) && !native?.simulator,
  diagnostic: Platform.OS === 'ios' && Boolean(native?.diagnosticAvailable),
};

/** Caller owns foreground mini-computer/viewer consent and the peer connection.
 * Diagnostic video is explicit and never substitutes for app capture.
 */
export async function startMobileComputerCapture(mode: CaptureMode = 'app') {
  if (!native || !mobileCaptureCapabilities[mode]) {
    throw new Error(mode === 'app'
      ? 'Live app capture requires a native build on a physical iPhone.'
      : 'Diagnostic video requires a debug iOS simulator build.');
  }
  const info = await native.start(mode);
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
