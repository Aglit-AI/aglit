import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { InferToolOutput, LiveStream, ToolInput, TypedToolId } from '@aglit-ai/types';
import { AppWindow, RefreshCw } from 'lucide-react';

import type { ExecuteToolOptions, ToolExecutionResult } from '../../../hooks/useToolsAPI';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';

type RemoteWindowInfo = {
  id: string;
  title: string;
  isFrontmost: boolean;
};

type RemoteApplicationInfo = {
  name: string;
  appId: string;
  frontmost: boolean;
  windows: RemoteWindowInfo[];
  icon?: string | null;
};

type DesktopMirroringDialogProps = {
  isOpen: boolean;
  isPublicLayout: boolean;
  activeStream: LiveStream | null;
  visualStreams: LiveStream[];
  attachmentSessionId: string | null;
  targetSessionId: string | null;
  ensureSessionId?: () => Promise<string | null>;
  agentId: string | null;
  allowSessionActions: boolean;
  showInfo: (message: string) => void;
  executeTool: <TToolId extends TypedToolId, TArgs extends ToolInput<TToolId>>(
    options: ExecuteToolOptions<TToolId, TArgs>
  ) => Promise<ToolExecutionResult<InferToolOutput<TToolId, TArgs>>>;
  onClose: () => void;
  onOpenStream: (sessionId: string, streamId: string, source: string) => void;
  useUniversalWindowedSizing: boolean;
};

export const DesktopMirroringDialog = memo(function DesktopMirroringDialog({
  isOpen,
  isPublicLayout,
  activeStream,
  visualStreams,
  attachmentSessionId,
  targetSessionId,
  ensureSessionId,
  agentId,
  allowSessionActions,
  showInfo,
  executeTool,
  onClose,
  onOpenStream,
  useUniversalWindowedSizing,
}: DesktopMirroringDialogProps) {
  const [remoteApps, setRemoteApps] = useState<RemoteApplicationInfo[]>([]);
  const [remoteAppsLoading, setRemoteAppsLoading] = useState(false);
  const [remoteAppsError, setRemoteAppsError] = useState<string | null>(null);
  const lastAppsFetchRef = useRef(0);
  const pendingAppOpenRef = useRef<{ appId: string; windowId?: string } | null>(null);
  const pendingAppTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(targetSessionId);
  const [startingDesktop, setStartingDesktop] = useState(false);
  const [desktopStartStatus, setDesktopStartStatus] = useState<string | null>(null);

  useEffect(() => {
    setResolvedSessionId(targetSessionId);
  }, [targetSessionId]);

  const fetchRemoteApps = useCallback(
    async (force = false) => {
      if (!isPublicLayout) return;
      const now = Date.now();
      if (!force && now - lastAppsFetchRef.current < 5000) {
        return;
      }
      lastAppsFetchRef.current = now;
      setRemoteAppsLoading(true);
      setRemoteAppsError(null);
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'list',
          },
          agentId: agentId ?? undefined,
          sessionId: resolvedSessionId ?? undefined,
          x_aglit_ai_tool_reason: 'UI: List running desktop apps',
          userInitiated: true,
        });
        if (!result.success || !result.data) {
          throw new Error(result.error || 'Tool execution failed');
        }
        const apps =
          (
            result.data as {
              apps?: {
                appId?: string;
                appName?: string;
                windows?: { windowId?: string; title?: string }[];
              }[];
            }
          ).apps ?? [];
        const normalized = apps
          .filter(app => app?.appId || app?.appName)
          .map(app => ({
            name: app.appName || app.appId || 'Unknown App',
            appId: app.appId || app.appName || 'unknown',
            frontmost: false,
            windows: (app.windows || []).map(window => ({
              id: window.windowId || '',
              title: window.title || '',
              isFrontmost: false,
            })),
          }));
        setRemoteApps(normalized);
      } catch (error) {
        console.warn('[DesktopMirroringDialog] Failed to fetch running apps:', error);
        setRemoteAppsError('Unable to load running applications.');
      } finally {
        setRemoteAppsLoading(false);
      }
    },
    [agentId, executeTool, isPublicLayout, resolvedSessionId]
  );

  useEffect(() => {
    if (!isOpen || !isPublicLayout) return;
    void fetchRemoteApps();
  }, [fetchRemoteApps, isOpen, isPublicLayout]);

  const findMatchingStream = useCallback(
    (appId: string, windowId?: string) => {
      const normalizedAppId = appId.toLowerCase();
      const byWindow = windowId
        ? visualStreams.find(
            stream =>
              stream.appId?.toLowerCase() === normalizedAppId && stream.windowId === windowId
          )
        : null;
      if (byWindow) return byWindow;
      return visualStreams.find(stream => stream.appId?.toLowerCase() === normalizedAppId) ?? null;
    },
    [visualStreams]
  );

  useEffect(() => {
    if (!pendingAppOpenRef.current) return;
    const pending = pendingAppOpenRef.current;
    const match = findMatchingStream(pending.appId, pending.windowId);
    if (!match) return;
    const sessionId = match.sessionId ?? resolvedSessionId ?? targetSessionId;
    if (!sessionId) return;
    onOpenStream(sessionId, match.streamId, 'computer_footer');
    pendingAppOpenRef.current = null;
    if (pendingAppTimeoutRef.current) {
      clearTimeout(pendingAppTimeoutRef.current);
      pendingAppTimeoutRef.current = null;
    }
  }, [findMatchingStream, onOpenStream, resolvedSessionId, targetSessionId]);

  useEffect(() => {
    return () => {
      if (pendingAppTimeoutRef.current) {
        clearTimeout(pendingAppTimeoutRef.current);
        pendingAppTimeoutRef.current = null;
      }
    };
  }, []);

  const handleOpenApp = useCallback(
    async (app: RemoteApplicationInfo) => {
      const sessionId = resolvedSessionId ?? (ensureSessionId ? await ensureSessionId() : null);
      if (!sessionId) {
        showInfo('No active session to open the app.');
        return;
      }
      if (resolvedSessionId !== sessionId) {
        setResolvedSessionId(sessionId);
      }
      if (!allowSessionActions) {
        showInfo('App access is not available for this session.');
        return;
      }
      const targetWindow = app.windows.find(window => window.isFrontmost) ?? app.windows[0] ?? null;
      if (!targetWindow) {
        showInfo('No window available for that application.');
        return;
      }
      const existing = findMatchingStream(app.appId, targetWindow.id);
      if (existing) {
        onOpenStream(sessionId, existing.streamId, 'computer_footer');
        return;
      }
      pendingAppOpenRef.current = { appId: app.appId, windowId: targetWindow.id };
      if (pendingAppTimeoutRef.current) {
        clearTimeout(pendingAppTimeoutRef.current);
      }
      pendingAppTimeoutRef.current = setTimeout(() => {
        if (!pendingAppOpenRef.current) return;
        pendingAppOpenRef.current = null;
        showInfo('App stream did not start. Try again.');
      }, 7000);
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'view',
            appId: app.appId,
            windowId: Number.isFinite(Number(targetWindow.id))
              ? Number(targetWindow.id)
              : undefined,
            windowTitle: targetWindow.title,
            visionMode: 'skip',
            fast: true,
          },
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          x_aglit_ai_tool_reason: 'UI: Open app stream',
          userInitiated: true,
        });
        if (!result.success) {
          pendingAppOpenRef.current = null;
          if (pendingAppTimeoutRef.current) {
            clearTimeout(pendingAppTimeoutRef.current);
            pendingAppTimeoutRef.current = null;
          }
          showInfo(result.error || 'Unable to start that app stream.');
        }
      } catch (error) {
        pendingAppOpenRef.current = null;
        if (pendingAppTimeoutRef.current) {
          clearTimeout(pendingAppTimeoutRef.current);
          pendingAppTimeoutRef.current = null;
        }
        console.warn('[DesktopMirroringDialog] Failed to start app stream:', error);
        showInfo('Unable to start that app stream.');
      }
    },
    [
      agentId,
      allowSessionActions,
      ensureSessionId,
      executeTool,
      findMatchingStream,
      onOpenStream,
      resolvedSessionId,
      showInfo,
    ]
  );

  const footerApps = useMemo(() => remoteApps.filter(app => app.windows.length > 0), [remoteApps]);

  const handleStartDesktop = useCallback(async () => {
    setDesktopStartStatus('Starting desktop stream...');
    if (!allowSessionActions) {
      setDesktopStartStatus('Desktop access is not available for this session.');
      showInfo('Desktop access is not available for this session.');
      return;
    }
    const sessionId = resolvedSessionId ?? (ensureSessionId ? await ensureSessionId() : null);
    if (!sessionId) {
      setDesktopStartStatus('No active session to open the computer.');
      showInfo('No active session to open the computer.');
      return;
    }
    if (resolvedSessionId !== sessionId) {
      setResolvedSessionId(sessionId);
    }
    setStartingDesktop(true);
    try {
      const result = await executeTool({
        toolName: 'p1_desktop',
        args: {
          action: 'view',
          appId: 'desktop',
          display: 1,
          visionMode: 'skip',
          fast: true,
        },
        agentId: agentId ?? undefined,
        sessionId,
        x_aglit_ai_tool_reason: 'UI: Start desktop stream (dialog)',
        userInitiated: true,
      });
      if (!result.success) {
        setDesktopStartStatus(result.error || 'Unable to start the desktop stream.');
        showInfo(result.error || 'Unable to start the desktop stream.');
      } else {
        setDesktopStartStatus('Waiting for desktop stream...');
      }
    } catch (error) {
      console.warn('[DesktopMirroringDialog] Failed to start desktop stream:', error);
      setDesktopStartStatus('Unable to start the desktop stream.');
      showInfo('Unable to start the desktop stream.');
    } finally {
      setStartingDesktop(false);
    }
  }, [agentId, allowSessionActions, ensureSessionId, executeTool, resolvedSessionId, showInfo]);

  if (!isOpen) return null;

  return (
    <div
      className={`${
        useUniversalWindowedSizing ? 'absolute inset-0' : 'fixed inset-0'
      } z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pointer-events-auto`}
      onClick={onClose}
      onMouseDown={onClose}
    >
      <div
        className={`relative w-full overflow-hidden bg-slate-900 border border-slate-700/60 shadow-2xl ${
          useUniversalWindowedSizing
            ? isPublicLayout
              ? 'h-full max-h-[calc(100vh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-1rem)] m-2 rounded-2xl'
              : 'h-full max-h-full m-0 rounded-none'
            : 'max-w-4xl h-[85vh] max-h-[85vh] m-4 rounded-xl'
        } pointer-events-auto`}
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Computer"
      >
        <div className="flex items-center justify-between border-b border-slate-800/70 bg-slate-950/80 px-4 py-3">
          <div className="text-sm font-semibold text-slate-100">
            {activeStream?.appName || 'Computer'}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-slate-700/60 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
            aria-label="Close desktop stream"
            title="Close"
          >
            Close
          </button>
        </div>
        <div className="relative h-[calc(100%-44px)] w-full">
          {activeStream ? (
            <LiveStreamWindow
              event={activeStream}
              attachmentSessionId={attachmentSessionId ?? undefined}
              variant="full"
              onClose={onClose}
              showControls={false}
              className="w-full h-full"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
              <div className="flex flex-col items-center gap-3 text-center px-6">
                <div className="h-10 w-10 rounded-full border border-slate-700/70 bg-slate-900/70 animate-pulse" />
                <div className="text-sm font-medium">Starting desktop stream…</div>
                <div className="text-xs text-slate-400">
                  This can take a moment while the host captures the screen.
                </div>
                {desktopStartStatus ? (
                  <div className="text-xs text-slate-300">{desktopStartStatus}</div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleStartDesktop()}
                  disabled={startingDesktop}
                  className="mt-2 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 disabled:opacity-60"
                >
                  {startingDesktop ? 'Starting…' : 'Retry Start'}
                </button>
              </div>
            </div>
          )}
        </div>
        {isPublicLayout ? (
          <div className="absolute left-0 right-0 bottom-0 px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3 bg-gradient-to-t from-slate-950/95 via-slate-950/80 to-transparent">
            <div className="flex items-center gap-2 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/60 scrollbar-track-transparent">
              {footerApps.map(app => (
                <button
                  key={app.appId}
                  type="button"
                  onClick={() => void handleOpenApp(app)}
                  className="flex-shrink-0 inline-flex items-center gap-2 rounded-full border border-slate-700/70 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500/70 hover:text-white"
                  title={app.name}
                >
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-800/70 overflow-hidden">
                    {app.icon ? (
                      <img src={app.icon} alt={app.name} className="h-5 w-5 object-contain" />
                    ) : (
                      <AppWindow className="h-3.5 w-3.5 text-slate-300" />
                    )}
                  </span>
                  <span className="truncate max-w-[140px]">{app.name}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => void fetchRemoteApps(true)}
                disabled={remoteAppsLoading}
                className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-full border border-slate-700/60 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500/70 hover:text-white disabled:opacity-50"
                title="Refresh applications"
              >
                <RefreshCw
                  className={remoteAppsLoading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
                />
                {remoteAppsError ? 'Retry' : 'Refresh'}
              </button>
            </div>
            {remoteAppsError ? (
              <div className="mt-2 text-[11px] text-amber-200">{remoteAppsError}</div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});
