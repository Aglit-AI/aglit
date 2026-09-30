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
  onOpenHistory,
  onError,
}: {
  stream: LiveStream;
  agentId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  onFocused: () => void;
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
  try {
    const focused = await focusLiveStreamPreviewTarget({
      stream,
      agentId,
      sessionId,
      workspaceId,
      deviceId,
    });
    if (focused) onFocused();
    else onOpenHistory();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not focus this tab or window.';
    const unavailable =
      message.includes('No persisted ownership for the requested browser tab in this session') ||
      message.includes('Persisted browser target is no longer present');
    onError(
      unavailable
        ? 'That tab is no longer available to this chat. Select View all actions to see its saved activity.'
        : message
    );
  }
}
