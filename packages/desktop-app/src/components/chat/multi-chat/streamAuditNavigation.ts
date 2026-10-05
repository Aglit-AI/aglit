import type { LiveStream } from '@aglit-ai/types';

import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';

export async function openStreamAuditTarget({
  stream,
  agentId,
  sessionId,
  workspaceId,
  deviceId,
  onFocused,
  onOpenFrames,
  onOpenHistory,
  onError,
}: {
  stream: LiveStream;
  agentId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  onFocused: () => void;
  onOpenFrames: () => void;
  onOpenHistory: () => void;
  onError: (message: string) => void;
}): Promise<void> {
  if (stream.type && stream.type !== 'app' && stream.type !== 'browser') {
    onOpenHistory();
    return;
  }
  const kind = getVisualStreamType(stream.appId ?? '', stream.type);
  if (kind !== 'app' && kind !== 'browser') {
    onOpenHistory();
    return;
  }
  // Saved frames are local chat evidence. Never make opening them wait for a
  // remote tool round trip, or mistake missing ownership for a closed tab.
  onOpenFrames();
  try {
    const focused = await focusLiveStreamPreviewTarget({
      stream,
      agentId,
      sessionId,
      workspaceId,
      deviceId,
    });
    if (focused) onFocused();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not focus this tab or window.';
    const unavailable =
      message.includes('No persisted ownership for the requested browser tab in this session') ||
      message.includes('Persisted browser target is no longer present') ||
      message.includes('Tab no longer exists');
    if (!unavailable) onError(message);
  }
}
