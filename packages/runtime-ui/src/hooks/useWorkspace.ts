import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId } from '../api/private-native-runtime';
import { customerHostConfiguredEmployeeId, isCustomerHostGuestView } from '@/api/customer-host-transport';
import {
  buildAglitWorkspaces,
  getPreferredInitialAglitWorkspaceId,
  type AglitReferenceSummary,
} from '@/components/aglit/aglitWorkspaceModel';
import { ROOT_EMPLOYEE_ID } from '../components/chat/dialog/types';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';
import { useSelectedWorkspaceStore } from '@/stores/selectedWorkspaceStore';
import { useAgentStore } from '@/stores/agentStore';

// Resolve the current computer from local agents or its authenticated bootstrap.
// The deprecated package-reference catalogue is not a source of computers.
export function useWorkspace(options?: {
  forcedReferenceId?: string | null;
}) {
  const queryClient = useQueryClient();
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const activeAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const remoteContext = useRemoteScopeStore(state => state.activeContext);
  const remoteScopeEnabled = useRemoteScopeStore(state => state.enabled);
  const remoteDeviceId = useRemoteScopeStore(state => state.deviceId);
  const selectedWorkspaceId = useSelectedWorkspaceStore(state => state.selectedWorkspaceId);
  const setSelectedWorkspaceId = useSelectedWorkspaceStore(state => state.setSelectedWorkspaceId);
  const [refreshing, setRefreshing] = useState(false);
  const remoteRuntime = getRemoteRuntime();
  const nativeView = isCustomerHostGuestView() || isMobileNativeRuntimeView();
  const rootEmployeeId = nativeView
    ? mobileNativeRuntimeEmployeeId() ?? customerHostConfiguredEmployeeId()
    : ROOT_EMPLOYEE_ID;
  const rootAgent = agents.find(agent => agent.id === rootEmployeeId) ?? null;
  const scopedComputer = remoteRuntime.enabled || (remoteScopeEnabled && Boolean(remoteDeviceId));
  const routedWorkspaceId = nativeView ? null : options?.forcedReferenceId?.trim() ||
    (scopedComputer ? activeAccess?.workspaceId : null);
  const access = !nativeView && scopedComputer &&
    (!routedWorkspaceId || activeAccess?.workspaceId === routedWorkspaceId)
    ? activeAccess : null;
  const references = useMemo<AglitReferenceSummary[]>(() => access ? [{
    ...access,
    id: access.workspaceId,
    slug: access.slug,
    primaryAssistantEmployeeId: remoteContext?.resolvedEmployeeId ?? access.primaryAssistantEmployeeId,
  }] : [], [access, remoteContext?.resolvedEmployeeId]);
  const workspaces = useMemo(
    () => buildAglitWorkspaces(references, agents, rootAgent, { activeAccess: access }),
    [references, agents, rootAgent, access]
  );
  const preferredWorkspaceId = getPreferredInitialAglitWorkspaceId(workspaces, {
    workspaceId: routedWorkspaceId ?? access?.workspaceId,
  });
  const routedWorkspace = routedWorkspaceId
    ? workspaces.find(workspace => workspace.id === routedWorkspaceId)
    : null;
  const selectedWorkspace = routedWorkspace ??
    workspaces.find(workspace => workspace.id === selectedWorkspaceId) ??
    workspaces.find(workspace => workspace.id === preferredWorkspaceId) ?? workspaces[0];

  useEffect(() => {
    if (!routedWorkspaceId && !workspaces.some(workspace => workspace.id === selectedWorkspaceId)) {
      setSelectedWorkspaceId(preferredWorkspaceId, { selectionMode: 'auto' });
    }
  }, [routedWorkspaceId, workspaces, selectedWorkspaceId, preferredWorkspaceId, setSelectedWorkspaceId]);

  const refreshWorkspaces = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAgents({ force: true });
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
    } finally {
      setRefreshing(false);
    }
  }, [refreshAgents, queryClient]);

  return {
    canShowWorkspaceSelector: workspaces.length > 1,
    loading: false,
    refreshing,
    references,
    refreshWorkspaces,
    workspaces,
    selectedWorkspace,
    isResolvingRoutedWorkspace: Boolean(routedWorkspaceId && !routedWorkspace),
    setSelectedWorkspaceId,
  };
}
