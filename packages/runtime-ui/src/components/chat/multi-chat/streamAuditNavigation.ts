import type { LiveStream } from '@aglit-ai/types';

import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';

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
  const focused = await focusLiveStreamPreviewTarget({
    stream,
    employeeId,
    sessionId,
    deviceId,
    reveal: false,
  }).catch(() => false);
  if (focused) onFocused();
  else onFocusError?.('Unable to focus this target. Reconnect the device and try again.');
}
