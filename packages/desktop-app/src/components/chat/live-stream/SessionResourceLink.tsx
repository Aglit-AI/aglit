import { type ReactNode, Suspense, lazy, useRef, useState } from 'react';

import { type LiveStream, RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import {
  isDesktopStream,
  isTerminalStream,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import { snapshotToLiveStreamEvent } from '../dialog/chatDialogStateLiveStreams';
import { selectMiniChatDesktop } from '../multi-chat/miniChatNavigation';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { parseSessionResourceUri } from './sessionResourceUri';

const TerminalMirroringDialog = lazy(() =>
  import('../dialog/TerminalMirroringDialog').then(module => ({
    default: module.TerminalMirroringDialog,
  }))
);

export interface SessionResourceScope {
  agentId: string;
  sessionId: string;
  workspaceId?: string;
  deviceId?: string;
}

export function SessionResourceLink({
  href,
  scope,
  children,
}: {
  href: string;
  scope?: SessionResourceScope;
  children?: ReactNode;
}) {
  const busy = useRef(false);
  const [status, setStatus] = useState('');
  const [terminalTarget, setTerminalTarget] = useState<{
    scope: SessionResourceScope;
    stream: LiveStream;
  } | null>(null);
  const activate = async () => {
    if (busy.current) return;
    const reference = parseSessionResourceUri(href);
    if (!scope || !reference) {
      setStatus('This resource is not available in this conversation.');
      return;
    }
    busy.current = true;
    setStatus('Opening resource…');
    let targetScope = scope;
    if (
      reference.agentId !== scope.agentId ||
      reference.sessionId !== scope.sessionId ||
      (reference.deviceId !== undefined && reference.deviceId !== scope.deviceId)
    ) {
      if (!scope.deviceId || !scope.workspaceId) {
        busy.current = false;
        setStatus('This resource is not available without the chat device scope.');
        return;
      }
      try {
        const inventory = await getRuntimeAPI().requestEndpoint(
          RuntimeApiEndpoint.LIST_EMPLOYEE_STREAM_DEVICES,
          {
            input: {
              sessionId: scope.sessionId,
              agentId: scope.agentId,
              deviceId: scope.deviceId,
            },
            transport: 'http',
          }
        );
        const participant = inventory.participants?.find(
          candidate =>
            candidate.agentId === reference.agentId &&
            candidate.sessionId === reference.sessionId &&
            (!reference.deviceId || candidate.deviceId === reference.deviceId)
        );
        if (!participant)
          throw new Error('Resource is outside this chat’s authorized participants');
        targetScope = {
          ...scope,
          agentId: participant.agentId,
          sessionId: participant.sessionId,
          deviceId: participant.deviceId,
        };
      } catch {
        busy.current = false;
        setStatus('This resource is not available to this chat.');
        return;
      }
    }
    // A cross-device resource must be loaded through the target device proxy, even
    // if an identically named session/stream exists in the local cache.
    let stream =
      targetScope.deviceId !== scope.deviceId
        ? undefined
        : useLiveStreamStore.getState().streams[targetScope.sessionId]?.[reference.streamId];
    if (!stream) {
      try {
        const snapshots = await getRuntimeAPI().getLiveStreamState(
          targetScope.sessionId,
          targetScope.agentId,
          targetScope.workspaceId,
          targetScope.deviceId
        );
        const snapshot = snapshots?.[reference.streamId];
        if (
          snapshot &&
          snapshot.streamId === reference.streamId &&
          (!snapshot.agentId || snapshot.agentId === targetScope.agentId) &&
          (!snapshot.sessionId || snapshot.sessionId === targetScope.sessionId)
        ) {
          const restored = snapshotToLiveStreamEvent(
            snapshot,
            targetScope.sessionId,
            targetScope.agentId
          );
          if (restored) {
            useLiveStreamStore
              .getState()
              .hydrateStreams(targetScope.sessionId, [restored], targetScope.agentId);
            stream = restored;
          }
        }
      } catch {
        busy.current = false;
        setStatus('Could not load this resource. Try the link again.');
        return;
      }
    }
    if (
      !stream ||
      stream.agentId !== targetScope.agentId ||
      (stream.sessionId && stream.sessionId !== targetScope.sessionId)
    ) {
      busy.current = false;
      setStatus(
        'This live resource is no longer available. Ask the agent to reopen it in this conversation.'
      );
      return;
    }
    if (isTerminalStream(stream)) {
      // Open the existing PTY in the shared dialog. Changing the outer employee
      // stage can unmount the chat before its stream expansion event is handled.
      setTerminalTarget({ scope: targetScope, stream });
      setStatus('');
      busy.current = false;
      return;
    }
    if (scope.deviceId && scope.workspaceId && targetScope.deviceId) {
      useParticipantDesktopSelectionStore
        .getState()
        .select(
          JSON.stringify([scope.sessionId, scope.agentId, scope.workspaceId, scope.deviceId]),
          targetScope.deviceId
        );
    }
    if (
      targetScope.deviceId &&
      targetScope.workspaceId &&
      useRemoteRouteStore.getState().sessionId !== scope.sessionId
    ) {
      selectMiniChatDesktop(targetScope);
    }
    setStatus('');
    useFocusedLiveStreamStore.getState().focusStream({
      sessionId: targetScope.sessionId,
      streamId: stream.streamId,
      source: 'session_resource_link',
    });
    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${scope.sessionId}`, {
        detail: { type: 'live_stream_expand', streamId: stream.streamId },
      })
    );
    try {
      // PTYs and displays are controlled in the selected surface; neither needs
      // a replacement terminal, a new capture, or an OS window raise.
      if (isDesktopStream(stream)) return;
      const focused = await focusLiveStreamPreviewTarget({
        stream,
        ...targetScope,
      });
      if (!focused) setStatus('Stream selected; its window is not available to focus.');
    } catch {
      setStatus(
        'Stream selected, but its window could not be brought to the front. Ask the agent to restore this target in this conversation.'
      );
    } finally {
      busy.current = false;
    }
  };
  return (
    <span data-prevent-assistant-dialog>
      <a
        href={href}
        className="text-sky-600 underline underline-offset-2 rounded-sm focus-visible:ring-2 focus-visible:ring-sky-500"
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          void activate();
        }}
      >
        {children}
      </a>
      {status ? (
        <span role="status" className="ml-1 text-xs text-neutral-500">
          {status}
        </span>
      ) : null}
      {terminalTarget ? (
        <Suspense fallback={<span role="status">Opening terminal…</span>}>
          <TerminalMirroringDialog
            isOpen
            isPublicLayout={Boolean(terminalTarget.scope.deviceId)}
            targetSessionId={terminalTarget.scope.sessionId}
            agentId={terminalTarget.scope.agentId}
            workspaceId={terminalTarget.scope.workspaceId}
            deviceId={terminalTarget.scope.deviceId}
            allowSessionActions={false}
            showInfo={setStatus}
            executeTool={executeTool}
            initialTerminalSession={{
              sessionId: terminalTarget.scope.sessionId,
              streamId: terminalTarget.stream.streamId,
              terminalSessionId: terminalTarget.stream.windowId || terminalTarget.stream.streamId,
              agentId: terminalTarget.scope.agentId,
            }}
            availableTerminalStreams={[terminalTarget.stream]}
            onClose={() => setTerminalTarget(null)}
            useUniversalWindowedSizing
          />
        </Suspense>
      ) : null}
    </span>
  );
}
