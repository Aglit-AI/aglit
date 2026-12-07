import type { LiveStream } from '@aglit-ai/types';

import { isTerminalStream } from '../../../stores/liveStreamStore';

export type LiveStreamStripItem<T extends LiveStream = LiveStream> =
  | { kind: 'stream'; stream: T }
  | { kind: 'terminals'; latest: T; streams: T[] };

/**
 * Collapse a chat's terminal streams into one strip item so several near-identical
 * terminal tiles do not push browser and desktop tiles out of view.
 *
 * The input must already be in thumbnail order (newest first). A single terminal
 * stays an ordinary tile. Two or more become one group that takes the position of
 * the newest terminal and keeps the terminals in their original order. Every other
 * stream keeps its place.
 */
export function groupTerminalLiveStreams<T extends LiveStream>(streams: readonly T[]): LiveStreamStripItem<T>[] {
  const terminals = streams.filter(stream => isTerminalStream(stream));
  if (terminals.length < 2) {
    return streams.map(stream => ({ kind: 'stream', stream }));
  }
  const items: LiveStreamStripItem<T>[] = [];
  let grouped = false;
  for (const stream of streams) {
    if (!isTerminalStream(stream)) {
      items.push({ kind: 'stream', stream });
    } else if (!grouped) {
      grouped = true;
      items.push({ kind: 'terminals', latest: terminals[0], streams: terminals });
    }
  }
  return items;
}

export const terminalStreamLabel = (stream: LiveStream): string =>
  stream.displayName?.trim() || stream.windowName?.trim() || stream.appName?.trim() || 'Terminal';
