import { useEffect, useMemo, useState } from 'react';

type RemoteAccessE2EDebugPanelProps = {
  sessionId: string | null;
  resolvedAgentId: string | null;
  isInitializing: boolean;
  hasCompletedInitialAuthValidation: boolean;
  isAuthenticated: boolean;
  showLoginDialog: boolean;
  error: string | null;
  showInitialAuthOverlay: boolean;
  showSessionLoading: boolean;
  showBootstrapLoading: boolean;
};

type WindowDebugState = {
  viewerState?: {
    sessionId?: string | null;
    streamId?: string | null;
    fallbackToFrames?: boolean;
    webRtcConnected?: boolean;
    webRtcBootstrapping?: boolean;
    hasRemoteStream?: boolean;
    webRtcUnavailableMessage?: string | null;
    webRtcRemoteCryptoReady?: boolean;
  };
  window?: {
    sessionId?: string | null;
    streamId?: string | null;
    status?: string | null;
    shouldUseDedicatedWebRtc?: boolean;
    allowScopedRemoteDesktopFrameFallback?: boolean;
    allowFrameFallback?: boolean;
    visualFrameCount?: number;
  };
};

const shouldRenderPanel = (): boolean => {
  if (typeof window === 'undefined' || !import.meta.env.DEV) {
    return false;
  }
  const host = window.location.hostname;
  return host === '127.0.0.1' || host === 'localhost';
};

export function RemoteAccessE2EDebugPanel(props: RemoteAccessE2EDebugPanelProps) {
  const [windowDebugState, setWindowDebugState] = useState<WindowDebugState>({});

  useEffect(() => {
    if (!shouldRenderPanel()) {
      return;
    }
    const sync = () => {
      setWindowDebugState(
        ((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}) as WindowDebugState
      );
    };
    sync();
    const intervalId = window.setInterval(sync, 350);
    return () => window.clearInterval(intervalId);
  }, []);

  const stage = useMemo(() => {
    if (props.error) {
      return `error: ${props.error}`;
    }
    if (props.showLoginDialog) {
      return 'awaiting login';
    }
    if (!props.hasCompletedInitialAuthValidation || props.showInitialAuthOverlay) {
      return 'auth validation';
    }
    if (props.showSessionLoading || props.showBootstrapLoading || props.isInitializing) {
      return 'session settle';
    }
    if (!props.sessionId) {
      return 'session create';
    }
    if (windowDebugState.viewerState?.webRtcUnavailableMessage) {
      return `webrtc unavailable: ${windowDebugState.viewerState.webRtcUnavailableMessage}`;
    }
    if (windowDebugState.viewerState?.webRtcConnected) {
      return 'connected';
    }
    if (windowDebugState.viewerState?.webRtcBootstrapping) {
      return 'webrtc bootstrap';
    }
    return 'chat ready';
  }, [props, windowDebugState]);

  if (!shouldRenderPanel()) {
    return null;
  }

  return (
    <aside className="fixed bottom-3 right-3 z-[100004] w-[360px] rounded-xl border border-white/15 bg-slate-950/92 p-3 text-[11px] text-slate-200 shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-semibold text-sky-300">Remote E2E Debug</span>
        <span className="text-slate-400">{stage}</span>
      </div>
      <div className="space-y-1 font-mono">
        <div>session: {props.sessionId ?? 'none'}</div>
        <div>agent: {props.resolvedAgentId ?? 'none'}</div>
        <div>authReady: {String(props.hasCompletedInitialAuthValidation)}</div>
        <div>authenticated: {String(props.isAuthenticated)}</div>
        <div>initializing: {String(props.isInitializing)}</div>
        <div>loginDialog: {String(props.showLoginDialog)}</div>
        <div>sessionLoading: {String(props.showSessionLoading)}</div>
        <div>bootstrapLoading: {String(props.showBootstrapLoading)}</div>
        <div>
          workspaceAuthReady: {String((window as any).__AGLIT_WORKSPACE_AUTH_READY__ === true)}
        </div>
        <div>
          viewer.connected: {String(windowDebugState.viewerState?.webRtcConnected ?? false)}
        </div>
        <div>
          viewer.bootstrapping: {String(windowDebugState.viewerState?.webRtcBootstrapping ?? false)}
        </div>
        <div>
          viewer.remoteStream: {String(windowDebugState.viewerState?.hasRemoteStream ?? false)}
        </div>
        <div>viewer.streamId: {windowDebugState.viewerState?.streamId ?? 'none'}</div>
        <div>window.streamStatus: {windowDebugState.window?.status ?? 'none'}</div>
        <div>window.visualFrames: {String(windowDebugState.window?.visualFrameCount ?? 0)}</div>
        <div>
          window.frameFallback: {String(windowDebugState.window?.allowFrameFallback ?? false)}
        </div>
        {windowDebugState.viewerState?.webRtcUnavailableMessage ? (
          <div className="break-words text-amber-300">
            viewer.error: {windowDebugState.viewerState.webRtcUnavailableMessage}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
