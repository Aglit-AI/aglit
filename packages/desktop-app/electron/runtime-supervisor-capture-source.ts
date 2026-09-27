import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';

type DesktopCaptureTarget = Pick<PersistentDesktopPublisherOrchestration, 'displayId' | 'streamId'>;

const requestedDisplayId = (target: DesktopCaptureTarget | null): string => {
  if (typeof target?.displayId === 'number' && Number.isFinite(target.displayId)) {
    return String(target.displayId);
  }
  const streamId = target?.streamId.trim().toLowerCase() ?? '';
  return streamId.startsWith('display-') ? streamId.slice('display-'.length) : '';
};

/**
 * Selects an actual Electron DesktopCapturerSource for getDisplayMedia.
 *
 * A synthetic object with the same `screen:<index>:0` id is not sufficient on
 * macOS/ScreenCaptureKit: Chromium accepts the grant, then fails to start the
 * native video source. Preserve the object returned by desktopCapturer.
 */
export const selectEnumeratedDesktopCaptureSource = (
  sources: Electron.DesktopCapturerSource[],
  target: DesktopCaptureTarget | null
): Electron.DesktopCapturerSource | null => {
  if (sources.length === 0) return null;

  const displayId = requestedDisplayId(target);
  const displayIndex = /^\d+$/.test(displayId)
    ? Math.max(0, Number.parseInt(displayId, 10) - 1)
    : 0;

  return (
    sources.find(source => String(source.display_id ?? '') === displayId) ??
    sources.find(source => String(source.id).startsWith(`screen:${displayIndex}:`)) ??
    sources[displayIndex] ??
    sources[0] ??
    null
  );
};

/**
 * Builds the exact selection shape accepted by Electron's display-media
 * request handler. Audio must be omitted unless it is a supported loopback
 * source; passing `false` can invalidate an otherwise valid video grant.
 */
export const buildDesktopDisplayMediaSelection = (
  source: Electron.DesktopCapturerSource
): { video: Electron.DesktopCapturerSource } => ({ video: source });

export const rejectDesktopDisplayMediaSelection = (): Record<string, never> => ({});

/** Electron consumes the callback even when rejecting the selection throws. */
export const createDisplayMediaReply = <T>(
  callback: (selection: T) => void,
  onError: (error: unknown) => void
): ((selection: T) => void) => {
  let replied = false;
  return selection => {
    if (replied) return;
    replied = true;
    try {
      callback(selection);
    } catch (error) {
      onError(error);
    }
  };
};
