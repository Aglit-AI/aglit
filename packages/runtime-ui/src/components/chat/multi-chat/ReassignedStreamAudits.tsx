import { useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { useQuery } from '@tanstack/react-query';

import { getRuntimeAPI } from '../../../api/runtime-api';
import type { ChatRouteTarget } from '../../../utils/chatRouteTarget';
import { getVisualFrameAssetPath } from '../../../utils/visualFrameAsset';
import { appendSessionAssetDeviceScope } from '../../shared/secureMediaRouting';
import { ActivityStreamDialog } from '../dialog/ActivityStreamDialog';
import { snapshotToLiveStreamEvent } from '../dialog/chatDialogStateLiveStreams';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';

export function ReassignedStreamAudits({
  source,
  accountScopeKey,
  authEpoch,
}: {
  source: ChatRouteTarget;
  accountScopeKey: string | null;
  authEpoch: number;
}) {
  const [activeAuditId, setActiveAuditId] = useState<string | null>(null);
  const { sessionId, deviceId, employeeId } = source;
  const { data: audits } = useQuery({
    queryKey: ['reassigned-stream-audits', accountScopeKey, authEpoch, deviceId, employeeId, sessionId],
    enabled: Boolean(accountScopeKey && employeeId),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      if (!employeeId) return [];
      // Source files stay in their original session. The session-assets endpoint
      // separately authorizes access to the original employee and device.
      const snapshots = await getRuntimeAPI().getLiveStreamState(sessionId, employeeId, deviceId);
      return Object.values(snapshots ?? {}).flatMap((snapshot: LiveStream) => {
        if (!snapshot || !Array.isArray(snapshot.frames) || snapshot.frames.length === 0) return [];
        if ((snapshot.sessionId && snapshot.sessionId !== sessionId) ||
            (snapshot.employeeId && snapshot.employeeId !== employeeId)) return [];
        const stream = snapshotToLiveStreamEvent(snapshot, sessionId, employeeId, { assumeFinalized: true });
        if (!stream) return [];
        const frames = (stream.frames ?? []).map(frame => {
          if (frame.type === 'terminal' && typeof frame.path === 'string') {
            return { ...frame, path: appendSessionAssetDeviceScope(frame.path, source) };
          }
          if (frame.type === 'visual') {
            const asset = getVisualFrameAssetPath(frame);
            if (asset) {
              const path = appendSessionAssetDeviceScope(asset, source);
              return { ...frame, path, sessionAssetUri: path };
            }
          }
          return frame;
        });
        return [{ ...stream, frames }];
      });
    },
  });
  const selected = audits?.find(stream => stream.streamId === activeAuditId);
  return (
    <>
      {audits?.map(stream => (
        <CollapsedStreamPreview
          key={stream.streamId}
          sessionId={sessionId}
          streamId={stream.streamId}
          stream={stream}
          deviceId={deviceId}
          savedAuditOnly
          onExpand={() => setActiveAuditId(stream.streamId)}
          onOpenAudit={() => setActiveAuditId(stream.streamId)}
        />
      ))}
      {selected ? (
        <ActivityStreamDialog
          isOpen
          stream={selected}
          sessionId={sessionId}
          employeeId={employeeId}
          deviceId={deviceId}
          savedAuditOnly
          onClose={() => setActiveAuditId(null)}
        />
      ) : null}
    </>
  );
}
