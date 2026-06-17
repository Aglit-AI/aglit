import React from 'react';

import {
  isDefaultWorkspace,
  normalizePrimaryAssistantAgentId,
  resolveWorkspaceCanonicalId,
} from '../components/aglit/aglitWorkspaceModel';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useRemoteWorkspaceSelectionStore } from '../stores/remoteWorkspaceSelectionStore';
import { useWorkspace } from './useWorkspace';

export function useRemoteWorkspaceSelection() {
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const syncSelection = useRemoteWorkspaceSelectionStore(state => state.syncSelection);

  const forcedReferenceId = React.useMemo(
    () => routeWorkspaceId?.trim() || remoteScopeWorkspaceId?.trim() || null,
    [remoteScopeWorkspaceId, routeWorkspaceId]
  );
  const workspaceState = useWorkspace({ forcedReferenceId });
  const isRemoteScopedPage = Boolean(
    forcedReferenceId || remoteScopeDeviceId?.trim() || routeDeviceId?.trim()
  );
  const remoteHeaderWorkspaces = React.useMemo(
    () =>
      isRemoteScopedPage
        ? workspaceState.workspaces.filter(workspace => !isDefaultWorkspace(workspace))
        : workspaceState.workspaces,
    [isRemoteScopedPage, workspaceState.workspaces]
  );
  const selectedHeaderWorkspaceId = React.useMemo(() => {
    if (
      forcedReferenceId &&
      remoteHeaderWorkspaces.some(workspace => workspace.id === forcedReferenceId)
    ) {
      return forcedReferenceId;
    }
    const matchingWorkspace = remoteHeaderWorkspaces.find(
      workspace => workspace.id === workspaceState.selectedWorkspace.id
    );
    return (
      matchingWorkspace?.id ?? remoteHeaderWorkspaces[0]?.id ?? workspaceState.selectedWorkspace.id
    );
  }, [forcedReferenceId, remoteHeaderWorkspaces, workspaceState.selectedWorkspace.id]);
  const headerWorkspaces = React.useMemo(
    () =>
      remoteHeaderWorkspaces.some(workspace => workspace.id === workspaceState.selectedWorkspace.id)
        ? remoteHeaderWorkspaces
        : [...remoteHeaderWorkspaces, workspaceState.selectedWorkspace],
    [remoteHeaderWorkspaces, workspaceState.selectedWorkspace]
  );
  const isDefaultSelectedWorkspace = isDefaultWorkspace(workspaceState.selectedWorkspace);
  const canonicalSelectedWorkspaceId = isDefaultSelectedWorkspace
    ? null
    : resolveWorkspaceCanonicalId(workspaceState.selectedWorkspace);
  const workspaceId = forcedReferenceId || canonicalSelectedWorkspaceId || null;
  const deviceId =
    remoteHeaderSelectedDeviceId?.trim() ||
    remoteScopeDeviceId?.trim() ||
    routeDeviceId?.trim() ||
    null;
  const primaryAgentId =
    normalizePrimaryAssistantAgentId(workspaceState.selectedWorkspace.primaryAssistantAgentId) ||
    normalizePrimaryAssistantAgentId(remoteResolvedContext?.resolvedAgentId) ||
    ROOT_AGENT_ID;
  const primaryAgentName =
    workspaceState.selectedWorkspace.primaryAssistantName?.trim() ||
    remoteResolvedContext?.resolvedAgentName?.trim() ||
    workspaceState.selectedWorkspace.label ||
    'Aglit';
  const source = forcedReferenceId ? (routeWorkspaceId?.trim() ? 'route' : 'scope') : 'workspace';

  React.useEffect(() => {
    syncSelection({
      workspaceId,
      deviceId,
      primaryAgentId,
      primaryAgentName,
      selectedWorkspaceId: workspaceState.selectedWorkspace.id,
      headerWorkspaceId: selectedHeaderWorkspaceId,
      source,
    });
  }, [
    deviceId,
    primaryAgentId,
    primaryAgentName,
    selectedHeaderWorkspaceId,
    source,
    syncSelection,
    workspaceId,
    workspaceState.selectedWorkspace.id,
  ]);

  return {
    ...workspaceState,
    forcedReferenceId,
    isRemoteScopedPage,
    headerWorkspaces,
    selectedHeaderWorkspaceId,
    workspaceId,
    deviceId,
    primaryAgentId,
    primaryAgentName,
    source,
  };
}
