import { type ReactElement, useCallback, useEffect, useState } from 'react';

import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';

import { type InitSessionParams, runtimeAPI } from '../api/runtime-api';
import { CompanyEmailLoginDialog } from '../components/CompanyEmailLoginDialog';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { RemoteMobileSurfaceFrame } from '../components/remote/RemoteMobileSurfaceFrame';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
} from '../components/terminal/InteractiveTerminal';
import { REMOTE_API_PREFIX } from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { executeTool } from '../hooks/useToolsAPI';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  detectMobileEmbed,
  hasMobileBridgeReady,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import { notifyRemoteChatSessionChanged } from '../utils/remoteScopedNavigation';
import { isCanonicalRemoteDeviceSurfaceLocation } from '../utils/remoteSurfaceScope';

const terminalLaunchPromises = new Map<string, Promise<TerminalSessionDescriptor>>();
const TERMINAL_LAUNCH_REUSE_TIMEOUT_MS = 15000;
const TERMINAL_OPEN_TIMEOUT_MS = 20000;
const REMOTE_TERMINAL_DEBUG_KEY = '__AGLIT_REMOTE_TERMINAL_DEBUG__';
const REMOTE_TERMINAL_SESSION_CONTEXT = 'remote-terminal';
const REMOTE_TERMINAL_START_DIRECTORY_STORAGE_PREFIX = 'aglit.remoteTerminal.startDirectory';
const DEFAULT_REMOTE_TERMINAL_START_DIRECTORY = '~';

const normalizeWorkspaceScopedAgentId = (
  agentId: string | null | undefined,
  workspaceId: string | null
): string | null => {
  const trimmed = agentId?.trim() || null;
  if (!trimmed) {
    return null;
  }
  if (workspaceId && trimmed === ROOT_AGENT_ID) {
    return null;
  }
  return trimmed;
};

const getNow = (): number => {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
};

const updateRemoteTerminalDebug = (patch: Record<string, unknown>): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const current = ((window as any)[REMOTE_TERMINAL_DEBUG_KEY] ?? {}) as Record<string, unknown>;
  (window as any)[REMOTE_TERMINAL_DEBUG_KEY] = {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  };
};

const logRemoteTerminalDebug = (message: string, patch: Record<string, unknown> = {}): void => {
  const payload = {
    ...patch,
    timestampMs: getNow(),
  };
  console.info(`[RemoteTerminalPage] ${message}`, payload);
  updateRemoteTerminalDebug({
    lastEvent: message,
    ...patch,
  });
};

const readRemoteSurfaceQueryParam = (name: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const value = new URLSearchParams(window.location.search).get(name)?.trim();
  return value || null;
};

const normalizeStartDirectory = (value: string | null | undefined): string => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_REMOTE_TERMINAL_START_DIRECTORY;
};

const quoteShellPath = (value: string): string => {
  if (value === '~' || value.startsWith('~/')) {
    return value;
  }
  return "'" + value.replace(/'/g, "'\\''") + "'";
};

const getStartDirectoryStorageKey = (deviceId: string | null, workspaceId: string | null): string =>
  [
    REMOTE_TERMINAL_START_DIRECTORY_STORAGE_PREFIX,
    deviceId?.trim() || 'device',
    workspaceId?.trim() || 'default',
  ].join(':');

const readStoredStartDirectory = (storageKey: string): string => {
  if (typeof window === 'undefined') {
    return DEFAULT_REMOTE_TERMINAL_START_DIRECTORY;
  }
  try {
    return normalizeStartDirectory(window.localStorage.getItem(storageKey));
  } catch {
    return DEFAULT_REMOTE_TERMINAL_START_DIRECTORY;
  }
};

const waitForExistingTerminalLaunch = async (
  existingLaunch: Promise<TerminalSessionDescriptor>
): Promise<
  | { status: 'completed'; descriptor: TerminalSessionDescriptor }
  | { status: 'failed' | 'timed-out' }
> => {
  return Promise.race([
    existingLaunch.then(
      descriptor => ({ status: 'completed' as const, descriptor }),
      () => ({ status: 'failed' as const })
    ),
    new Promise<{ status: 'timed-out' }>(resolve => {
      window.setTimeout(() => resolve({ status: 'timed-out' }), TERMINAL_LAUNCH_REUSE_TIMEOUT_MS);
    }),
  ]);
};

const withTerminalTimeout = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  onTimeout?: () => void
): Promise<T> => {
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          onTimeout?.();
          reject(new Error(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
};

export function RemoteTerminalPage() {
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const querySessionId = readRemoteSurfaceQueryParam('sessionId');
  const queryAgentId = readRemoteSurfaceQueryParam('agentId');
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const pushRoute = useRemoteRouteStore(state => state.pushRoute);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return hasMobileBridgeReady();
  });
  const [mobileAuthReady, setMobileAuthReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return !isMobileEmbed || hasMobileRemoteAuthMaterial();
  });
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurfaceLocation();
  const remoteSurfaceReady = mobileBridgeReady && mobileAuthReady;
  const effectiveWorkspaceId = remoteScopeWorkspaceId?.trim() || routeWorkspaceId?.trim() || null;
  const effectiveDeviceId = remoteScopeDeviceId?.trim() || null;
  const startDirectoryStorageKey = getStartDirectoryStorageKey(
    effectiveDeviceId,
    effectiveWorkspaceId
  );
  const [startDirectory, setStartDirectory] = useState(() =>
    readStoredStartDirectory(startDirectoryStorageKey)
  );
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? querySessionId : routeSessionId
  );

  useEffect(() => {
    setStartDirectory(readStoredStartDirectory(startDirectoryStorageKey));
  }, [startDirectoryStorageKey]);
  const {
    status: authStatus,
    error: authError,
    isReady: authReady,
    requiresEmail,
    requiresTwoFactor,
    refresh: refreshAuthGate,
    handleTwoFactorComplete,
  } = useRemoteSurfaceAuthGate(isMobileEmbed ? remoteSurfaceReady : true, {
    workspaceId: effectiveWorkspaceId,
    deviceId: effectiveDeviceId,
  });
  const effectiveAuthStatus = authStatus;
  const effectiveAuthError = authError;
  const effectiveAuthReady = authReady;
  const effectiveRequiresEmail = requiresEmail;
  const effectiveRequiresTwoFactor = requiresTwoFactor;
  const [terminalAutoLaunchKey] = useState(0);

  const handleSetStartDirectory = useCallback(
    (sendInput: (data: string) => void) => {
      if (typeof window === 'undefined') {
        return;
      }
      const nextValue = window.prompt('Set start directory', startDirectory);
      if (nextValue === null) {
        return;
      }
      const nextDirectory = normalizeStartDirectory(nextValue);
      setStartDirectory(nextDirectory);
      try {
        window.localStorage.setItem(startDirectoryStorageKey, nextDirectory);
      } catch {
        // Persistence is best-effort; the current terminal still updates below.
      }
      sendInput(`cd ${quoteShellPath(nextDirectory)}\r`);
      updateRemoteTerminalDebug({ startDirectory: nextDirectory });
    },
    [startDirectory, startDirectoryStorageKey]
  );

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const sessionInitializationAgentId =
    normalizeWorkspaceScopedAgentId(routeSessionInitAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(routeAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(queryAgentId, effectiveWorkspaceId) ||
    normalizeWorkspaceScopedAgentId(remoteResolvedContext?.resolvedAgentId, effectiveWorkspaceId) ||
    ROOT_AGENT_ID;
  const effectiveAgentId = sessionInitializationAgentId?.trim() || undefined;
  const resolvedTerminalAgentId = effectiveAgentId ?? ROOT_AGENT_ID;

  useEffect(() => {
    const pageStartMs = getNow();
    updateRemoteTerminalDebug({
      pageStartMs,
      routeWorkspaceId,
      querySessionId,
      queryAgentId,
      routeDeviceId: remoteScopeDeviceId?.trim() || null,
      canonicalRemoteDeviceSurface,
      effectiveWorkspaceId,
      effectiveDeviceId,
      sessionInitializationAgentId,
      isMobileEmbed,
    });
    logRemoteTerminalDebug('page-mount', {
      pageStartMs,
      effectiveWorkspaceId,
      effectiveDeviceId,
      sessionInitializationAgentId,
      isMobileEmbed,
    });
  }, [
    canonicalRemoteDeviceSurface,
    effectiveDeviceId,
    effectiveWorkspaceId,
    isMobileEmbed,
    remoteScopeDeviceId,
    queryAgentId,
    querySessionId,
    routeWorkspaceId,
    sessionInitializationAgentId,
  ]);

  useEffect(() => {
    if (!effectiveAuthReady) {
      return;
    }
    const debugState = ((window as any)?.[REMOTE_TERMINAL_DEBUG_KEY] ?? {}) as Record<
      string,
      unknown
    >;
    const pageStartMs =
      typeof debugState.pageStartMs === 'number' ? (debugState.pageStartMs as number) : null;
    const authReadyMs = getNow();
    logRemoteTerminalDebug('auth-ready', {
      authReadyMs,
      authReadyLatencyMs: pageStartMs === null ? null : authReadyMs - pageStartMs,
      effectiveWorkspaceId,
      effectiveDeviceId,
    });
  }, [effectiveAuthReady, effectiveDeviceId, effectiveWorkspaceId]);

  useEffect(() => {
    const remoteApiBasePath = REMOTE_API_PREFIX;
    applyRemoteRuntimeWindowState({
      apiBasePath: remoteApiBasePath,
      pageBasePath: remoteApiBasePath.replace(/\/api$/, ''),
      authReady: effectiveAuthReady,
    });
  }, [effectiveAuthReady, effectiveWorkspaceId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileBridgeReady(true);
      return;
    }

    if (!isMobileEmbed) {
      setMobileBridgeReady(true);
      return;
    }

    if ((window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true) {
      setMobileBridgeReady(true);
      return;
    }

    const handleReady = () => {
      setMobileBridgeReady(true);
    };
    window.addEventListener('aglitMobileBridgeReady', handleReady);

    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleReady);
    };
  }, [isMobileEmbed]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileAuthReady(true);
      return;
    }

    if (!isMobileEmbed) {
      setMobileAuthReady(true);
      return;
    }

    if (hasMobileRemoteAuthMaterial()) {
      setMobileAuthReady(true);
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;

    const finish = (ready: boolean) => {
      if (!cancelled) {
        setMobileAuthReady(ready);
      }
    };

    const check = () => {
      if (cancelled) {
        return;
      }
      if (hasMobileRemoteAuthMaterial()) {
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
        }
        finish(true);
      }
    };

    const handleRuntimeUpdate = () => {
      check();
    };

    window.addEventListener('aglitMobileBridgeReady', handleRuntimeUpdate);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleRuntimeUpdate);
    pollTimer = window.setInterval(check, 100);

    return () => {
      cancelled = true;
      window.removeEventListener('aglitMobileBridgeReady', handleRuntimeUpdate);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleRuntimeUpdate);
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
    };
  }, [isMobileEmbed]);

  const ensureRemoteBrowserSession = useCallback(async (): Promise<boolean> => {
    if (
      effectiveAuthReady &&
      !effectiveRequiresTwoFactor &&
      !effectiveRequiresEmail &&
      effectiveAuthStatus === 'ready'
    ) {
      logRemoteTerminalDebug('ensure-remote-browser-session-already-ready', {
        canonicalRemoteDeviceSurface,
        effectiveWorkspaceId,
        effectiveDeviceId,
      });
      return true;
    }

    const result = await refreshAuthGate({
      silent: true,
      forceValidateMobileBootstrap: false,
    });
    logRemoteTerminalDebug('ensure-remote-browser-session', {
      result,
      canonicalRemoteDeviceSurface,
      effectiveWorkspaceId,
      effectiveDeviceId,
      authStatus: effectiveAuthStatus,
      authReady: effectiveAuthReady,
      requiresTwoFactor: effectiveRequiresTwoFactor,
      requiresEmail: effectiveRequiresEmail,
    });
    return result;
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAuthReady,
    effectiveAuthStatus,
    effectiveDeviceId,
    effectiveRequiresEmail,
    effectiveRequiresTwoFactor,
    effectiveWorkspaceId,
    isMobileEmbed,
    refreshAuthGate,
  ]);

  const ensureSession = useCallback(async (): Promise<{ sessionId: string; agentId: string }> => {
    const ensureStartMs = getNow();
    logRemoteTerminalDebug('ensure-session:start', {
      ensureStartMs,
      hasSessionId: Boolean(sessionId),
      canonicalRemoteDeviceSurface,
      effectiveWorkspaceId,
      sessionInitializationAgentId,
    });
    if (sessionId) {
      logRemoteTerminalDebug('ensure-session:reuse-existing', {
        ensureDurationMs: getNow() - ensureStartMs,
        sessionId,
      });
      return { sessionId, agentId: resolvedTerminalAgentId };
    }
    const initParams: InitSessionParams = canonicalRemoteDeviceSurface
      ? {
          agentId: resolvedTerminalAgentId,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
          context: REMOTE_TERMINAL_SESSION_CONTEXT,
          remotelyInitiated: true,
        }
      : {
          agentId: resolvedTerminalAgentId,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
          context: REMOTE_TERMINAL_SESSION_CONTEXT,
          userInitiated: true,
        };
    const initStartMs = getNow();
    const initResult = await runtimeAPI.initSession(initParams);
    logRemoteTerminalDebug('ensure-session:init-session-complete', {
      initDurationMs: getNow() - initStartMs,
      ensureDurationMs: getNow() - ensureStartMs,
      sessionId: initResult.sessionId,
      initAgentId: sessionInitializationAgentId,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: canonicalRemoteDeviceSurface ? null : initResult.sessionId,
      agentId: resolvedTerminalAgentId,
      sessionInitAgentId: resolvedTerminalAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'terminal',
    });
    return {
      sessionId: initResult.sessionId,
      agentId: resolvedTerminalAgentId,
    };
  }, [
    canonicalRemoteDeviceSurface,
    replaceRoute,
    resolvedTerminalAgentId,
    effectiveWorkspaceId,
    sessionId,
    sessionInitializationAgentId,
  ]);

  const launchTerminal = useCallback(async (): Promise<TerminalSessionDescriptor> => {
    const launchStartMs = getNow();
    const launchKey = (() => {
      if (typeof window !== 'undefined' && window.location.pathname.trim().length > 0) {
        return `${window.location.pathname.trim()}${window.location.search}`;
      }
      return [
        canonicalRemoteDeviceSurface ? 'canonical' : 'scoped',
        effectiveWorkspaceId ?? 'no-workspace',
        sessionId ?? 'no-session',
        sessionInitializationAgentId,
      ].join(':');
    })();

    const existingLaunch = terminalLaunchPromises.get(launchKey);
    if (existingLaunch) {
      const existingOutcome = await waitForExistingTerminalLaunch(existingLaunch);
      if (existingOutcome.status === 'completed') {
        return existingOutcome.descriptor;
      }
      terminalLaunchPromises.delete(launchKey);
      logRemoteTerminalDebug('launch-terminal:discard-stale-launch', {
        launchKey,
        previousStatus: existingOutcome.status,
      });
    }

    const nextLaunch = (async (): Promise<TerminalSessionDescriptor> => {
      logRemoteTerminalDebug('launch-terminal:start', {
        launchStartMs,
        launchKey,
      });
      const repaired = await ensureRemoteBrowserSession();
      if (!repaired) {
        throw new Error('Failed to establish remote session.');
      }
      const ensured = await ensureSession();
      logRemoteTerminalDebug('launch-terminal:session-ready', {
        launchLatencyMs: getNow() - launchStartMs,
        sessionId: ensured.sessionId,
        agentId: ensured.agentId,
      });
      const openTerminalStartMs = getNow();
      const result = await withTerminalTimeout(
        executeTool({
          toolName: 'p1_terminal',
          args: {
            action: 'open',
            workingDirectory: startDirectory,
            terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
          },
          agentId: ensured.agentId,
          sessionId: ensured.sessionId,
          workspaceId: effectiveWorkspaceId || undefined,
          profiles: {
            terminal: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
          },
          x_aglit_ai_tool_reason: 'UI: Open remote terminal page',
          userInitiated: true,
        }),
        TERMINAL_OPEN_TIMEOUT_MS,
        'Opening the terminal timed out. Please retry.',
        () => {
          logRemoteTerminalDebug('launch-terminal:tool-timeout', {
            openTerminalDurationMs: getNow() - openTerminalStartMs,
            sessionId: ensured.sessionId,
            agentId: ensured.agentId,
          });
        }
      );
      logRemoteTerminalDebug('launch-terminal:tool-complete', {
        openTerminalDurationMs: getNow() - openTerminalStartMs,
        totalLaunchDurationMs: getNow() - launchStartMs,
        success: result.success === true,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to open terminal.');
      }
      const data = result.data as { sessionId?: string; windowId?: string };
      const outputSessionId =
        typeof data.sessionId === 'string' && data.sessionId.trim().length > 0
          ? data.sessionId.trim()
          : ensured.sessionId;
      const windowId =
        typeof data.windowId === 'string' && data.windowId.trim().length > 0
          ? data.windowId.trim()
          : outputSessionId;
      return {
        sessionId: outputSessionId,
        streamId: windowId,
        terminalSessionId: windowId,
        agentId: ensured.agentId,
      };
    })();

    terminalLaunchPromises.set(launchKey, nextLaunch);
    try {
      return await nextLaunch;
    } finally {
      terminalLaunchPromises.delete(launchKey);
    }
  }, [effectiveWorkspaceId, ensureRemoteBrowserSession, ensureSession, startDirectory]);

  const handleOpenChat = useCallback(async () => {
    const repaired = await ensureRemoteBrowserSession();
    if (!repaired) {
      return;
    }
    const ensured = await ensureSession();
    pushRoute({
      view: 'chat',
      sessionId: ensured.sessionId,
      agentId: effectiveWorkspaceId && ensured.agentId === ROOT_AGENT_ID ? null : ensured.agentId,
      sessionInitAgentId: ensured.agentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
    });
    notifyRemoteChatSessionChanged(
      ensured.sessionId,
      effectiveWorkspaceId && ensured.agentId === ROOT_AGENT_ID ? null : ensured.agentId
    );
  }, [effectiveWorkspaceId, ensureRemoteBrowserSession, ensureSession, pushRoute]);

  useEffect(() => {
    const listener = () => {
      void handleOpenChat();
    };
    window.addEventListener('aglit:remote-surface-open-chat', listener);
    return () => {
      window.removeEventListener('aglit:remote-surface-open-chat', listener);
    };
  }, [handleOpenChat]);

  const renderMobileAwareStatus = (screen: ReactElement) =>
    isMobileEmbed ? (
      <RemoteMobileSurfaceFrame rotateOnSmallScreen={false}>{screen}</RemoteMobileSurfaceFrame>
    ) : (
      screen
    );

  if (!mobileBridgeReady || !mobileAuthReady) {
    return renderMobileAwareStatus(
      <RemoteSurfaceStatusScreen
        title="Preparing secure remote session..."
        message="Restoring mobile signing keys before the terminal starts."
        busy
      />
    );
  }

  if (!isMobileEmbed && effectiveRequiresTwoFactor) {
    return <RemoteTwoFactorPage onComplete={handleTwoFactorComplete} />;
  }

  if (!isMobileEmbed && effectiveRequiresEmail) {
    return (
      <CompanyEmailLoginDialog
        isOpen
        onSuccess={() => {
          void refreshAuthGate();
        }}
      />
    );
  }

  if (!isMobileEmbed && !effectiveAuthReady) {
    return renderMobileAwareStatus(
      <RemoteSurfaceStatusScreen
        title={
          effectiveAuthStatus === 'error'
            ? 'Remote access unavailable'
            : 'Checking secure remote access...'
        }
        message={effectiveAuthError || 'Verifying the remote session before opening the terminal.'}
        busy={effectiveAuthStatus === 'checking'}
        actionLabel={effectiveAuthStatus === 'checking' ? 'Checking...' : 'Retry'}
        onAction={() => void refreshAuthGate()}
      />
    );
  }

  const terminalSurface = (
    <div
      className={`h-full w-full overflow-hidden bg-slate-950 ${
        isMobileEmbed
          ? 'pt-[calc(max(env(safe-area-inset-top),0px)+3.5rem)] pl-[max(env(safe-area-inset-left),0px)] pr-[max(env(safe-area-inset-right),0px)]'
          : ''
      }`}
    >
      <InteractiveTerminal
        key={terminalAutoLaunchKey}
        launchTerminal={launchTerminal}
        autoLaunch={effectiveAuthReady}
        title=""
        inline
        showControls={false}
        showWrapper={false}
        onBack={undefined}
        transparentHeader={isMobileEmbed}
        showKeyboardPanel
        keyboardPanelPlacement="footer"
        hideHeaderTitle
        forceTextInputBridge={isMobileEmbed}
        showTextInputBridge={!isMobileEmbed}
        mobileEmbedMode={isMobileEmbed}
        showOpenChatButton
        onSetStartDirectory={handleSetStartDirectory}
        className="h-full rounded-none border-0 bg-transparent p-0 shadow-none"
        metadata={{
          surface: 'remote-device-terminal',
          userInitiated: true,
          agentId: resolvedTerminalAgentId,
        }}
      />
    </div>
  );

  if (isMobileEmbed) {
    return (
      <RemoteMobileSurfaceFrame rotateOnSmallScreen={false} showBack>
        {terminalSurface}
      </RemoteMobileSurfaceFrame>
    );
  }

  return <div className="absolute inset-0 overflow-hidden bg-slate-950">{terminalSurface}</div>;
}
