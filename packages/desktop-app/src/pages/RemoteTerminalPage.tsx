import { useCallback, useEffect, useState } from 'react';

import { runtimeAPI } from '../api/runtime-api';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
} from '../components/terminal/InteractiveTerminal';
import { REMOTE_WORKSPACE_RUNTIME_API_PREFIX } from '../config/api';
import { applyRemoteRuntimeWindowState } from '../config/remote-runtime';
import { executeTool } from '../hooks/useToolsAPI';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { detectMobileEmbed, handleMobileBackNavigation } from '../utils/mobileEmbed';

const REMOTE_DEVICE_FALLBACK_AGENT_ID = 'root-agent';
const isCanonicalRemoteDeviceSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  return /^\/devices\/[^/]+\/(computer|terminal)\/?$/.test(pathname);
};

const hasMobileRemoteAuthMaterial = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const win = window as any;
  const injectedEncryptionKeys = win.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  const hasInjectedAesKey =
    injectedEncryptionKeys &&
    typeof injectedEncryptionKeys === 'object' &&
    typeof injectedEncryptionKeys.aesKeyBase64 === 'string' &&
    injectedEncryptionKeys.aesKeyBase64.trim().length > 0;

  return (
    typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' &&
    hasInjectedAesKey &&
    win.__AGLIT_MOBILE_BRIDGE_READY__ === true
  );
};

export function RemoteTerminalPage() {
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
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
  const canonicalRemoteDeviceSurface = isCanonicalRemoteDeviceSurface();
  const [sessionId, setSessionId] = useState<string | null>(
    canonicalRemoteDeviceSurface ? null : routeSessionId
  );

  useEffect(() => {
    if (canonicalRemoteDeviceSurface) {
      return;
    }
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [canonicalRemoteDeviceSurface, routeSessionId, sessionId]);

  const effectiveAgentId = canonicalRemoteDeviceSurface
    ? REMOTE_DEVICE_FALLBACK_AGENT_ID
    : routeAgentId?.trim() ||
      activeAccess?.primaryAssistantAgentId?.trim() ||
      REMOTE_DEVICE_FALLBACK_AGENT_ID;
  const explicitAgentId =
    effectiveAgentId && effectiveAgentId !== REMOTE_DEVICE_FALLBACK_AGENT_ID
      ? effectiveAgentId
      : null;

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: routeWorkspaceId ?? null,
      apiBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
      pageBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
  }, [routeWorkspaceId]);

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
    if (!effectiveAgentId) {
      throw new Error('No primary assistant is available for this device.');
    }
    if (sessionId) {
      return { sessionId, agentId: effectiveAgentId };
    }
    const initResult = await runtimeAPI.initSession({
      agentId: effectiveAgentId,
      ...(routeWorkspaceId ? { workspaceId: routeWorkspaceId } : {}),
      userInitiated: true,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: canonicalRemoteDeviceSurface ? null : initResult.sessionId,
      agentId: explicitAgentId,
      ...(routeWorkspaceId ? { workspaceId: routeWorkspaceId } : {}),
      view: 'terminal',
    });
    return { sessionId: initResult.sessionId, agentId: effectiveAgentId };
  }, [
    canonicalRemoteDeviceSurface,
    effectiveAgentId,
    explicitAgentId,
    replaceRoute,
    routeWorkspaceId,
    sessionId,
  ]);

  const launchTerminal = useCallback(async (): Promise<TerminalSessionDescriptor> => {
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
  }, [ensureSession]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-slate-950">
      <InteractiveTerminal
        key={`remote-device-terminal-${sessionId ?? 'pending'}`}
        launchTerminal={launchTerminal}
        autoLaunch={mobileBridgeReady && mobileAuthReady}
        title="Terminal"
        inline
        showControls={false}
        showWrapper={false}
        onBack={isMobileEmbed ? handleMobileBackNavigation : undefined}
        transparentHeader={isMobileEmbed}
        showKeyboardPanel={isMobileEmbed}
        className="h-full rounded-none border-0 bg-transparent p-0 shadow-none"
        metadata={{ surface: 'remote-device-terminal', userInitiated: true }}
      />
    </div>
  );
}
