import { useCallback, useEffect, useState } from 'react';

import { runtimeAPI } from '../api/runtime-api';
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
} from '../components/terminal/InteractiveTerminal';
import { REMOTE_WORKSPACE_RUNTIME_API_PREFIX } from '../config/api';
import { applyRemoteRuntimeWindowState, getRemoteRuntime } from '../config/remote-runtime';
import { executeTool } from '../hooks/useToolsAPI';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';

const parseWorkspaceIdFromScopedAgentId = (agentId: string | null | undefined): string | null => {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  if (!trimmed.startsWith('ws_')) {
    return null;
  }
  const separatorIndex = trimmed.indexOf('-');
  if (separatorIndex <= 3) {
    return null;
  }
  return trimmed.slice(3, separatorIndex).trim() || null;
};

export function RemoteTerminalPage() {
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const replaceRoute = useRemoteRouteStore(state => state.replaceRoute);
  const [sessionId, setSessionId] = useState<string | null>(routeSessionId);

  useEffect(() => {
    if (routeSessionId && routeSessionId !== sessionId) {
      setSessionId(routeSessionId);
    }
  }, [routeSessionId, sessionId]);

  const effectiveAgentId =
    routeAgentId?.trim() || activeAccess?.primaryAssistantAgentId?.trim() || null;
  const effectiveWorkspaceId =
    activeAccess?.workspaceId?.trim() ||
    routeWorkspaceId?.trim() ||
    parseWorkspaceIdFromScopedAgentId(effectiveAgentId) ||
    getRemoteRuntime().workspaceId ||
    null;

  useEffect(() => {
    applyRemoteRuntimeWindowState({
      workspaceId: effectiveWorkspaceId,
      apiBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
      pageBasePath: REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\/api$/, ''),
      authReady: true,
    });
    if (typeof window !== 'undefined' && effectiveWorkspaceId) {
      (window as any).__AGLIT_WORKSPACE_AUTH_READY__ = true;
      (window as any).__AGLIT_ACCESS__ = {
        ...(((window as any).__AGLIT_ACCESS__ as Record<string, unknown> | undefined) ?? {}),
        workspaceId: effectiveWorkspaceId,
      };
    }
  }, [effectiveWorkspaceId]);

  const ensureSession = useCallback(async (): Promise<{ sessionId: string; agentId: string }> => {
    if (!effectiveAgentId) {
      throw new Error('No primary assistant is available for this device.');
    }
    if (sessionId) {
      return { sessionId, agentId: effectiveAgentId };
    }
    const initResult = await runtimeAPI.initSession({
      agentId: effectiveAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      userInitiated: true,
    });
    setSessionId(initResult.sessionId);
    replaceRoute({
      sessionId: initResult.sessionId,
      agentId: effectiveAgentId,
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      view: 'terminal',
    });
    return { sessionId: initResult.sessionId, agentId: effectiveAgentId };
  }, [effectiveAgentId, effectiveWorkspaceId, replaceRoute, sessionId]);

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
        autoLaunch
        title="Terminal"
        inline
        showControls={false}
        showWrapper={false}
        className="h-full rounded-none border-0 bg-transparent p-0 shadow-none"
        metadata={{ surface: 'remote-device-terminal', userInitiated: true }}
      />
    </div>
  );
}
