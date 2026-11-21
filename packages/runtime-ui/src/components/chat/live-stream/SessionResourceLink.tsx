import { type ReactNode, Suspense, lazy, useEffect, useRef, useState } from 'react';

import { type LiveStream, RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { executeTool } from '../../../hooks/useToolsAPI';
import {
  isDesktopStream,
  isFileStream,
  isTerminalStream,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { snapshotToLiveStreamEvent } from '../dialog/chatDialogStateLiveStreams';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { parseSessionResourceUri } from './sessionResourceUri';
import { openRegisteredDeviceStream } from './registeredDeviceStreamNavigation';

const TerminalMirroringDialog = lazy(() =>
  import('../dialog/TerminalMirroringDialog').then(module => ({
    default: module.TerminalMirroringDialog,
  }))
);

const FilePreviewDialog = lazy(() =>
  import('../dialog/FilePreviewDialog').then(module => ({ default: module.FilePreviewDialog }))
);

export interface SessionResourceScope {
  employeeId: string;
  sessionId: string;
  deviceId?: string;
}

export function SessionResourceLink({
  href,
  scope,
  children,
  className,
  openOnMount,
  onLiveOpened,
}: {
  href: string;
  scope?: SessionResourceScope;
  children?: ReactNode;
  className?: string;
  openOnMount?: boolean;
  onLiveOpened?: () => void;
}) {
  const linkRef = useRef<HTMLAnchorElement>(null);
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!openOnMount || autoOpened.current || !linkRef.current) return;
    autoOpened.current = true;
    linkRef.current.click();
  }, [openOnMount]);
  const busy = useRef(false);
  const [status, setStatus] = useState('');
  const [terminalTarget, setTerminalTarget] = useState<{
    scope: SessionResourceScope;
    stream: LiveStream;
  } | null>(null);
  const [fileTarget, setFileTarget] = useState<{ scope: SessionResourceScope; stream: LiveStream } | null>(null);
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
      reference.employeeId !== scope.employeeId ||
      reference.sessionId !== scope.sessionId ||
      (reference.deviceId !== undefined && reference.deviceId !== scope.deviceId)
    ) {
      if (!scope.deviceId) {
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
              employeeId: scope.employeeId,
              deviceId: scope.deviceId,
            },
            transport: 'http',
          }
        );
        const participant = inventory.participants?.find(
          candidate =>
            candidate.employeeId === reference.employeeId &&
            candidate.sessionId === reference.sessionId &&
            (!reference.deviceId || candidate.deviceId === reference.deviceId)
        );
        if (!participant)
          throw new Error('Resource is outside this chat’s authorized participants');
        targetScope = {
          ...scope,
          employeeId: participant.employeeId,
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
          targetScope.employeeId,
          targetScope.deviceId
        );
        const snapshot = snapshots?.[reference.streamId];
        if (
          snapshot &&
          snapshot.streamId === reference.streamId &&
          (!snapshot.employeeId || snapshot.employeeId === targetScope.employeeId) &&
          (!snapshot.sessionId || snapshot.sessionId === targetScope.sessionId)
        ) {
          const restored = snapshotToLiveStreamEvent(
            snapshot,
            targetScope.sessionId,
            targetScope.employeeId
          );
          if (restored) {
            useLiveStreamStore
              .getState()
              .hydrateStreams(targetScope.sessionId, [restored], targetScope.employeeId);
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
      stream.employeeId !== targetScope.employeeId ||
      (stream.sessionId && stream.sessionId !== targetScope.sessionId)
    ) {
      busy.current = false;
      setStatus(
        'This live resource is no longer available. Ask the agent to reopen it in this conversation.'
      );
      return;
    }
    if (isFileStream(stream)) {
      setFileTarget({ scope: targetScope, stream });
      setStatus('');
      busy.current = false;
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
    try {
      // Complete exact-target activation before opening the viewer. Changing the
      // outer route here can unmount this link and discard its pending action.
      if (!isDesktopStream(stream)) {
        const focused = await focusLiveStreamPreviewTarget({ stream, ...targetScope, reveal: false });
        if (!focused) throw new Error('Saved target is unavailable.');
      }
      const selection = new CustomEvent(`aglit-session-event-${scope.sessionId}`, {
        cancelable: true,
        detail: { type: 'live_stream_expand', streamId: stream.streamId, targetSessionId: targetScope.sessionId,
          targetDeviceId: targetScope.deviceId },
      });
      window.dispatchEvent(selection);
      if (!selection.defaultPrevented && !openRegisteredDeviceStream({
        ...stream,
        registeredDeviceId: stream.registeredDeviceId || targetScope.deviceId,
      }, targetScope.employeeId)) throw new Error('The owning device is unavailable.');
      setStatus('');
      onLiveOpened?.();
    } catch {
      setStatus('Could not focus this saved target. It may have closed or disconnected.');
    } finally {
      busy.current = false;
    }
  };
  return (
    <span data-prevent-assistant-dialog>
      <a
        ref={linkRef}
        href={href}
        className={className ?? 'text-sky-600 underline underline-offset-2 rounded-sm focus-visible:ring-2 focus-visible:ring-sky-500'}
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
            employeeId={terminalTarget.scope.employeeId}
            deviceId={terminalTarget.scope.deviceId}
            allowSessionActions={false}
            showInfo={setStatus}
            executeTool={executeTool}
            initialTerminalSession={{
              sessionId: terminalTarget.scope.sessionId,
              streamId: terminalTarget.stream.streamId,
              terminalSessionId: terminalTarget.stream.windowId || terminalTarget.stream.streamId,
              employeeId: terminalTarget.scope.employeeId,
            }}
            availableTerminalStreams={[terminalTarget.stream]}
            onClose={() => setTerminalTarget(null)}
            useUniversalWindowedSizing
          />
        </Suspense>
      ) : null}
      {fileTarget ? (
        <Suspense fallback={<span role="status">Opening file…</span>}>
          <FilePreviewDialog
            isOpen
            stream={fileTarget.stream}
            sessionId={fileTarget.scope.sessionId}
            deviceId={fileTarget.scope.deviceId}
            onClose={() => setFileTarget(null)}
          />
        </Suspense>
      ) : null}
    </span>
  );
}
