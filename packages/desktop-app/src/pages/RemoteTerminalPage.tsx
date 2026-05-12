import { useCallback, useEffect, useState } from 'react';

import { runtimeAPI, type InitSessionParams } from '../api/runtime-api';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { CompanyEmailLoginDialog } from '../components/CompanyEmailLoginDialog';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
} from '../components/terminal/InteractiveTerminal';
import {
  REMOTE_API_PREFIX,
} from '../config/api';
import { getRemoteSessionId } from '../config/api-auth-storage';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { executeTool } from '../hooks/useToolsAPI';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import {
  detectMobileEmbed,
  handleRemoteSurfaceBackNavigation,
  hasMobileBridgeReady,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import { isCanonicalRemoteDeviceSurfaceLocation } from '../utils/remoteSurfaceScope';

const terminalLaunchPromises = new Map<string, Promise<TerminalSessionDescriptor>>();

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

export function RemoteTerminalPage() {
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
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
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? null : routeSessionId
  );
  const {
    status: authStatus,
    error: authError,
    isReady: authReady,
    requiresEmail,
    requiresTwoFactor,
    refresh: refreshAuthGate,
    handleTwoFactorComplete,
  } = useRemoteSurfaceAuthGate(remoteSurfaceReady, {
    workspaceId: effectiveWorkspaceId,
    deviceId: effectiveDeviceId,
  });
  const effectiveAuthStatus = authStatus;
  const effectiveAuthError = authError;
  const effectiveAuthReady = authReady;
  const effectiveRequiresEmail = requiresEmail;
  const effectiveRequiresTwoFactor = requiresTwoFactor;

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
    normalizeWorkspaceScopedAgentId(remoteResolvedContext?.resolvedAgentId, effectiveWorkspaceId) ||
    (effectiveWorkspaceId ? null : ROOT_AGENT_ID);
  const effectiveAgentId = sessionInitializationAgentId?.trim() || undefined;
  const explicitAgentId = effectiveAgentId;
  const resolvedTerminalAgentId = effectiveAgentId ?? '';

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      apiBasePath: REMOTE_API_PREFIX,
      pageBasePath: REMOTE_API_PREFIX.replace(/\/api$/, ''),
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

  const ensureSession = useCallback(async (): Promise<{ sessionId: string; agentId: string }> => {
    if (sessionId) {
      return { sessionId, agentId: resolvedTerminalAgentId };
    }
    if (canonicalRemoteDeviceSurface) {
      const remoteSessionId = getRemoteSessionId();
      if (remoteSessionId) {
        setSessionId(remoteSessionId);
        return { sessionId: remoteSessionId, agentId: resolvedTerminalAgentId };
      }
      const authCheck = await runtimeAPI.checkAuth(undefined).catch(() => null);
      if (authCheck?.authenticated) {
        await applyRemoteSessionBootstrapPayload(authCheck, {
          logPrefix: '[RemoteTerminalPage]',
        });
        const restoredRemoteSessionId = getRemoteSessionId();
        if (restoredRemoteSessionId) {
          setSessionId(restoredRemoteSessionId);
          return { sessionId: restoredRemoteSessionId, agentId: resolvedTerminalAgentId };
        }
      }
      throw new Error('Remote session ID is required before opening the terminal.');
    }
    const initParams: InitSessionParams = canonicalRemoteDeviceSurface
      ? sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            remotelyInitiated: true,
          }
        : {
            useDefaultAgent: true,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            remotelyInitiated: true,
          }
      : sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
          }
        : {
            workspaceId: effectiveWorkspaceId as string,
            userInitiated: true,
          };
    const initResult = await runtimeAPI.initSession(initParams);
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: canonicalRemoteDeviceSurface ? null : initResult.sessionId,
      agentId: explicitAgentId ?? sessionInitializationAgentId,
      sessionInitAgentId: sessionInitializationAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'terminal',
    });
    return {
      sessionId: initResult.sessionId,
      agentId: resolvedTerminalAgentId,
    };
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAgentId,
    explicitAgentId,
    replaceRoute,
    resolvedTerminalAgentId,
    effectiveWorkspaceId,
    sessionId,
    sessionInitializationAgentId,
  ]);

  const launchTerminal = useCallback(async (): Promise<TerminalSessionDescriptor> => {
    const launchKey = (() => {
      if (typeof window !== 'undefined' && window.location.pathname.trim().length > 0) {
        return window.location.pathname.trim();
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
      return existingLaunch;
    }

    const nextLaunch = (async (): Promise<TerminalSessionDescriptor> => {
      const ensured = await ensureSession();
      const result = await executeTool({
        toolName: 'p1_terminal',
        args: {
          action: 'open',
          workingDirectory: '~',
        },
        agentId: ensured.agentId,
        sessionId: ensured.sessionId,
        x_aglit_ai_tool_reason: 'UI: Open remote terminal page',
        userInitiated: true,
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
  }, [ensureSession]);

  if (!mobileBridgeReady || !mobileAuthReady) {
    return (
      <RemoteSurfaceStatusScreen
        title="Preparing secure remote session..."
        message="Restoring mobile signing keys before the terminal starts."
        busy
        showBack={isMobileEmbed}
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
    return (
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

  if (effectiveWorkspaceId && !sessionInitializationAgentId && !sessionId) {
    return (
      <RemoteSurfaceStatusScreen
        title="Preparing workspace assistant..."
        message="Resolving the workspace assistant before opening the terminal."
        busy
      />
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden bg-slate-950">
      <InteractiveTerminal
        launchTerminal={launchTerminal}
        autoLaunch={effectiveAuthReady}
        title=""
        inline
        showControls={false}
        showWrapper={false}
        onBack={handleRemoteSurfaceBackNavigation}
        transparentHeader={isMobileEmbed}
        showKeyboardPanel
        hideHeaderTitle
        forceTextInputBridge
        mobileEmbedMode={isMobileEmbed}
        className="h-full rounded-none border-0 bg-transparent p-0 shadow-none"
        metadata={{ surface: 'remote-device-terminal', userInitiated: true }}
      />
    </div>
  );
}
