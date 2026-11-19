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
}: {
  stream: LiveStream;
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
  onFocused: () => void;
  onOpenAudit: () => void;
}): Promise<void> {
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
  else onOpenAudit();
}
