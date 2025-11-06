import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';

declare module '@aglit-ai/types/dist/live-stream-types' {
  interface LiveStreamMedia {
    /**
     * Optional format hint for text-based live stream entries (e.g. "ansi", "markdown").
     * Older versions of the shared types omitted this field, so we augment it here
     * until the packaged definitions catch up.
     */
    format?: string | null;
  }
}

export type LiveStreamMediaWithFormat = LiveStreamMedia;
