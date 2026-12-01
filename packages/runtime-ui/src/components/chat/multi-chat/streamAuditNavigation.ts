import type { LiveStream } from '@aglit-ai/types';

import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { openThenFocus } from './openThenFocus';

export async function openStreamAuditTarget({
  stream,
  employeeId,
  sessionId,
  deviceId,
  onFocused,
  onOpenAudit,
  onFocusError,
}: {
  stream: LiveStream;
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
  onFocused: () => void;
  onOpenAudit: () => void;
  onFocusError?: (message: string) => void;
}): Promise<void> {
  if (stream.targetAvailability === 'unavailable') {
    onOpenAudit();
    return;
  }
  if (stream.type && stream.type !== 'app' && stream.type !== 'browser') {
    onOpenAudit();
    return;
  }
  const kind = getVisualStreamType(stream.appId ?? '', stream.type);
  if (kind !== 'app' && kind !== 'browser') {
    onOpenAudit();
    return;
  }
  await openThenFocus({
    focus: () => focusLiveStreamPreviewTarget({ stream, employeeId, sessionId, deviceId, reveal: false }),
    onOpen: onFocused,
    onFocusError,
  });
}
