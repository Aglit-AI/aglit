export type FrameThrottleState = {
  lastSent: number;
  pending: (() => void | Promise<void>) | null;
  timeout: NodeJS.Timeout | null;
};

export const BROWSER_STREAM_FRAME_INTERVAL_DEFAULT_MS = 250;
export const BROWSER_STREAM_FRAME_INTERVAL_FOCUSED_MS = 120;
export const BROWSER_STREAM_SAMPLE_RATE_DEFAULT = 4;
export const BROWSER_STREAM_SAMPLE_RATE_FOCUSED = 3;
export const DESKTOP_STREAM_FRAME_INTERVAL_MS = 1000; // Reduced from 2500ms to match capture rate for smoother updates
