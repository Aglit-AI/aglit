import { NativeModules, Platform } from 'react-native';
import { MediaStream } from 'react-native-webrtc';

export type MobileDesktopSnapshot = { base64: string; mimeType: 'image/jpeg'; width: number; height: number };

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
  snapshotDesktopThumbnail?(viewTag: number): Promise<MobileDesktopSnapshot>;
  snapshotDesktopView(viewTag: number): Promise<MobileDesktopSnapshot>;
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

/** One bounded real UIView/WebKit frame; independent of any RTC publisher. */
export async function snapshotMobileDesktopView(viewTag: number): Promise<MobileDesktopSnapshot> {
  if (!native || !mobileCaptureCapabilities['view-render'] || typeof native.snapshotDesktopView !== 'function') {
    throw new Error('Desktop snapshots require the native iOS renderer.');
  }
  if (!Number.isSafeInteger(viewTag) || viewTag <= 0) throw new Error('An owned native desktop view tag is required.');
  const snapshot = await native.snapshotDesktopView(viewTag);
  if (snapshot.mimeType !== 'image/jpeg' || !Number.isSafeInteger(snapshot.width) || !Number.isSafeInteger(snapshot.height) ||
      snapshot.width < 1 || snapshot.height < 1 || Math.max(snapshot.width, snapshot.height) > 1024 ||
      typeof snapshot.base64 !== 'string' || !snapshot.base64.length || snapshot.base64.length > 600000) {
    throw new Error('The native desktop snapshot exceeded its bounds.');
  }
  return snapshot;
}

/** A small real frame for employee lists, never a full-resolution tool proof. */
export async function snapshotMobileDesktopThumbnail(viewTag: number): Promise<MobileDesktopSnapshot> {
  const capture = Platform.OS === 'android' ? NativeModules.MobileBrowserModule?.snapshotDesktopThumbnail : native?.snapshotDesktopThumbnail;
  if (!capture) throw new Error('Update Aglit to capture employee thumbnails');
  const snapshot: MobileDesktopSnapshot = await capture(viewTag);
  if (snapshot.mimeType !== 'image/jpeg' || !Number.isSafeInteger(snapshot.width) || !Number.isSafeInteger(snapshot.height) ||
      snapshot.width < 1 || snapshot.height < 1 || Math.max(snapshot.width, snapshot.height) > 256 ||
      typeof snapshot.base64 !== 'string' || !snapshot.base64.length || snapshot.base64.length > 32768) throw new Error('Employee thumbnail exceeded its bounds');
  return snapshot;
}
