import { useCallback, useEffect, useState } from 'react';

import { runtimeAPI, type InitSessionParams } from '../api/runtime-api';
import { RemoteSurfaceStatusScreen } from '../components/remote/RemoteSurfaceStatusScreen';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
} from '../components/terminal/InteractiveTerminal';
import {
  REMOTE_API_PREFIX,
  getPublicChatAuthSessionId,
  getRemoteDeviceId,
  getRemoteSessionToken,
  getRemoteWorkspaceIdFromLocation,
} from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { useRemoteSurfaceAuthGate } from '../hooks/useRemoteSurfaceAuthGate';
import { executeTool } from '../hooks/useToolsAPI';
import { RemoteTwoFactorPage } from '../pages/RemoteTwoFactorPage';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import {
  detectMobileEmbed,
  handleRemoteSurfaceBackNavigation,
  hasMobileRemoteAuthMaterial,
} from '../utils/mobileEmbed';
import { isCanonicalRemoteDeviceSurfaceLocation } from '../utils/remoteSurfaceScope';

const terminalLaunchPromises = new Map<string, Promise<TerminalSessionDescriptor>>();

export function RemoteTerminalPage() {
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const isMobileEmbed = detectMobileEmbed();
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return !isMobileEmbed || (window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true;
  });
  const [mobileAuthReady, setMobileAuthReady] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }
    return !isMobileEmbed || hasMobileRemoteAuthMaterial();
  });
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurfaceLocation();
  const remoteSurfaceReady = mobileBridgeReady && mobileAuthReady;
  const effectiveWorkspaceId =
    routeWorkspaceId?.trim() ||
    getRemoteWorkspaceIdFromLocation() ||
    remoteResolvedContext?.workspaceId?.trim() ||
    null;
  const effectiveDeviceId = getRemoteDeviceId();
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? null : routeSessionId
  );
  const {
    status: authStatus,
    error: authError,
    isReady: authReady,
    requiresTwoFactor,
    refresh: refreshAuthGate,
    handleTwoFactorComplete,
  } = useRemoteSurfaceAuthGate(remoteSurfaceReady, {
    workspaceId: effectiveWorkspaceId,
    deviceId: effectiveDeviceId,
  });
  const bypassMobileSurfaceAuthGate = isMobileEmbed && hasMobileRemoteAuthMaterial();
  const hasStoredRemoteAuthMaterial =
    Boolean(getRemoteSessionToken()) || Boolean(getPublicChatAuthSessionId());
  const bypassStoredRemoteSurfaceAuthGate =
    canonicalRemoteDeviceSurface && !isMobileEmbed && hasStoredRemoteAuthMaterial;
  const effectiveAuthStatus =
    bypassMobileSurfaceAuthGate || bypassStoredRemoteSurfaceAuthGate ? 'ready' : authStatus;
  const effectiveAuthError = bypassMobileSurfaceAuthGate ? null : authError;
  const effectiveAuthReady =
    bypassMobileSurfaceAuthGate || bypassStoredRemoteSurfaceAuthGate || authReady;
  const effectiveRequiresTwoFactor =
    bypassMobileSurfaceAuthGate || bypassStoredRemoteSurfaceAuthGate ? false : requiresTwoFactor;

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const sessionInitializationAgentId =
    routeSessionInitAgentId?.trim() ||
    routeAgentId?.trim() ||
    remoteResolvedContext?.resolvedAgentId?.trim() ||
    (effectiveWorkspaceId ? null : ROOT_AGENT_ID);
  const effectiveAgentId = canonicalRemoteDeviceSurface ? null : sessionInitializationAgentId;
  const explicitAgentId = effectiveAgentId ?? undefined;
  const resolvedTerminalAgentId =
    effectiveAgentId ?? sessionInitializationAgentId ?? ROOT_AGENT_ID;

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: effectiveWorkspaceId,
      apiBasePath: REMOTE_API_PREFIX,
      pageBasePath: REMOTE_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
  }, [effectiveWorkspaceId]);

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
    const initParams: InitSessionParams = canonicalRemoteDeviceSurface
      ? sessionInitializationAgentId
        ? {
            agentId: sessionInitializationAgentId,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
          }
        : {
            useDefaultAgent: true,
            ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
            userInitiated: true,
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
