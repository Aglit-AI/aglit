export const DESKTOP_LIVE_STREAM_START_TIMEOUT_MESSAGE =
  'Timed out starting desktop live stream';

export type DesktopStreamStartTimeoutResult = {
  success: false;
  message: string;
};

export const buildDesktopLiveStreamStartTimeoutResult = (): DesktopStreamStartTimeoutResult => ({
  success: false,
  message: DESKTOP_LIVE_STREAM_START_TIMEOUT_MESSAGE,
});
