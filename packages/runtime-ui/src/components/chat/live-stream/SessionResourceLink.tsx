import { type ReactNode, Suspense, lazy, useEffect, useRef, useState } from 'react';

import { type LiveStream, RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { getRemoteUserEmail } from '../../../config/api-auth-storage';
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
import { openLiveStreamDesktop, openRegisteredDeviceStream } from './registeredDeviceStreamNavigation';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';

const TerminalMirroringDialog = lazy(() =>
  import('../dialog/TerminalMirroringDialog').then(module => ({
    default: module.TerminalMirroringDialog,
  }))
);

const FilePreviewDialog = lazy(() =>
  import('../dialog/FilePreviewDialog').then(module => ({ default: module.FilePreviewDialog }))
);

// Resource links resolve their stream before opening: an authorized-participant
// read for cross-chat links and the owning session's saved live-stream state. Both
// are device round trips, so links near the screen resolve ahead of the tap and
// every link of one chat shares a single read per scope. Only successful reads are
// kept, briefly, in memory and per account; the device still verifies every request,
// and opening still activates the exact saved target before showing it.
const RESOURCE_READ_TTL_MS = 30_000;
const resourceReads = new Map<string, { expiresAt: number; request: Promise<unknown> }>();

function sharedResourceRead<T>(key: unknown[], read: () => Promise<T>): Promise<T> {
  const cacheKey = JSON.stringify([getRemoteUserEmail()?.trim().toLowerCase() ?? '', ...key]);
  const cached = resourceReads.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.request as Promise<T>;
  const request = read();
  resourceReads.set(cacheKey, { expiresAt: Date.now() + RESOURCE_READ_TTL_MS, request });
  void request.catch(() => {
    if (resourceReads.get(cacheKey)?.request === request) resourceReads.delete(cacheKey);
  });
  if (resourceReads.size > 128) {
    const now = Date.now();
    for (const [entryKey, entry] of resourceReads) {
      if (entry.expiresAt <= now) resourceReads.delete(entryKey);
    }
  }
  return request;
}

function forgetResourceRead(key: unknown[]): void {
  resourceReads.delete(JSON.stringify([getRemoteUserEmail()?.trim().toLowerCase() ?? '', ...key]));
}

type ResourceResolution =
  | { ok: true; targetScope: SessionResourceScope; stream: LiveStream; restored: boolean }
  | { ok: false; message: string };

async function resolveSessionResource(
  href: string,
  scope: SessionResourceScope | undefined
): Promise<ResourceResolution> {
  const reference = parseSessionResourceUri(href);
  if (!scope || !reference) {
    return { ok: false, message: 'This resource is not available in this conversation.' };
  }
  let targetScope = scope;
  if (
    reference.employeeId !== scope.employeeId ||
    reference.sessionId !== scope.sessionId ||
    (reference.deviceId !== undefined && reference.deviceId !== scope.deviceId)
  ) {
    if (!scope.deviceId) {
      return { ok: false, message: 'This resource is not available without the chat device scope.' };
    }
    const chatDeviceId = scope.deviceId;
    const inventoryKey = ['participants', chatDeviceId, scope.employeeId, scope.sessionId];
    try {
      const inventory = await sharedResourceRead(inventoryKey, () =>
        getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_EMPLOYEE_STREAM_DEVICES, {
          input: {
            sessionId: scope.sessionId,
            employeeId: scope.employeeId,
            deviceId: chatDeviceId,
          },
          transport: 'http',
        })
      );
      const participant = inventory.participants?.find(
        candidate =>
          candidate.employeeId === reference.employeeId &&
          candidate.sessionId === reference.sessionId &&
          (!reference.deviceId || candidate.deviceId === reference.deviceId)
      );
      if (!participant) {
        // A participant can join after the cached read; ask the device again next time.
        forgetResourceRead(inventoryKey);
        throw new Error('Resource is outside this chat’s authorized participants');
      }
      targetScope = {
        ...scope,
        employeeId: participant.employeeId,
        sessionId: participant.sessionId,
        deviceId: participant.deviceId,
      };
    } catch {
      return { ok: false, message: 'This resource is not available to this chat.' };
    }
  }
  // A cross-device resource must be loaded through the target device proxy, even
  // if an identically named session/stream exists in the local cache.
  const cachedStream =
    targetScope.deviceId !== scope.deviceId
      ? undefined
      : useLiveStreamStore.getState().streams[targetScope.sessionId]?.[reference.streamId];
  let stream: LiveStream | undefined = cachedStream;
  let restored = false;
  if (!stream) {
    const stateKey = ['live-state', targetScope.deviceId ?? '', targetScope.employeeId, targetScope.sessionId];
    try {
      const snapshots = await sharedResourceRead(stateKey, () =>
        getRuntimeAPI().getLiveStreamState(
          targetScope.sessionId,
          targetScope.employeeId,
          targetScope.deviceId
        )
      );
      const snapshot = snapshots?.[reference.streamId];
      if (
        snapshot &&
        snapshot.streamId === reference.streamId &&
        (!snapshot.employeeId || snapshot.employeeId === targetScope.employeeId) &&
        (!snapshot.sessionId || snapshot.sessionId === targetScope.sessionId)
      ) {
        stream =
          snapshotToLiveStreamEvent(snapshot, targetScope.sessionId, targetScope.employeeId) ??
          undefined;
        restored = Boolean(stream);
      } else {
        // The agent may have opened this resource after the cached read.
        forgetResourceRead(stateKey);
      }
    } catch {
      return { ok: false, message: 'Could not load this resource. Try the link again.' };
    }
  }
  if (
    !stream ||
    stream.employeeId !== targetScope.employeeId ||
    (stream.sessionId && stream.sessionId !== targetScope.sessionId)
  ) {
    return {
      ok: false,
      message:
        'This live resource is no longer available. Ask the agent to reopen it in this conversation.',
    };
  }
  return { ok: true, targetScope, stream, restored };
}

let viewerChunksRequested = false;
function preloadResourceViewers(): void {
  if (viewerChunksRequested) return;
  viewerChunksRequested = true;
  void Promise.all([
    import('../dialog/TerminalMirroringDialog'),
    import('../dialog/FilePreviewDialog'),
    import('./LazyTerminalStreamView'),
  ]).catch(() => {
    viewerChunksRequested = false;
  });
}

/** Resolve a resource link before it is tapped; failures are simply retried on tap. */
function prefetchSessionResource(href: string, scope: SessionResourceScope | undefined): void {
  if (!scope || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  preloadResourceViewers();
  void resolveSessionResource(href, scope).catch(() => undefined);
}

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
  const prefetchScopeKey = scope
    ? JSON.stringify([scope.deviceId ?? '', scope.employeeId, scope.sessionId])
    : '';
  useEffect(() => {
    const element = linkRef.current;
    if (!element || !scope || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        prefetchSessionResource(href, scope);
      },
      { rootMargin: '600px 0px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
    // scope is identified by prefetchScopeKey; a new object with the same scope is the same link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href, prefetchScopeKey]);
  const busy = useRef(false);
  const [status, setStatus] = useState('');
  const [openFailed, setOpenFailed] = useState(false);
  const [terminalTarget, setTerminalTarget] = useState<{
    scope: SessionResourceScope;
    stream: LiveStream;
  } | null>(null);
  const [fileTarget, setFileTarget] = useState<{ scope: SessionResourceScope; stream: LiveStream } | null>(null);
  const activate = async () => {
    if (busy.current) return;
    busy.current = true;
    setOpenFailed(false);
    setStatus('');
    const describeOpenFailure = (error: unknown) => {
      console.warn('[SessionResourceLink] Could not open saved stream:', error);
      return 'Could not open this stream. It may have closed or disconnected.';
    };
    // A prefetched link resolves at once; only a real wait shows progress.
    const statusTimer = setTimeout(() => setStatus('Opening resource…'), 150);
    const resolution = await resolveSessionResource(href, scope)
      .catch((error: unknown) => ({ ok: false as const, message: describeOpenFailure(error) }))
      .finally(() => clearTimeout(statusTimer));
    if (!resolution.ok) {
      busy.current = false;
      setStatus(resolution.message);
      setOpenFailed(true);
      return;
    }
    const { targetScope, stream } = resolution;
    if (resolution.restored) {
      useLiveStreamStore
        .getState()
        .hydrateStreams(targetScope.sessionId, [stream], targetScope.employeeId);
    }
    if (!scope) {
      busy.current = false;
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
      if (isFloatingChatViewport(window)) {
        if (!openLiveStreamDesktop(stream, targetScope)) throw new Error('The owning device is unavailable.');
        setStatus('');
        onLiveOpened?.();
        return;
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
    } catch (error) {
      setStatus(describeOpenFailure(error));
      setOpenFailed(true);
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
        onPointerEnter={() => prefetchSessionResource(href, scope)}
        onTouchStart={() => prefetchSessionResource(href, scope)}
        onFocus={() => prefetchSessionResource(href, scope)}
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
      {openFailed ? (
        <button type="button" className="ml-1 text-xs underline" onClick={event => {
          event.stopPropagation();
          void activate();
        }}>
          Retry
        </button>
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
