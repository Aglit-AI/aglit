import React from 'react';

import {
  type AglitWorkspace,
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
import {
  resolveRemoteManagedWorkspaceReference,
  resolveRemoteWorkspaceDeviceId,
  selectRemoteDeviceMetadataCandidates,
} from './remoteDeviceWorkspaceSelection';
import { useWorkspace } from './useWorkspace';

export function useRemoteWorkspaceSelection() {
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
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
  const selectedRemoteDeviceId = resolveRemoteWorkspaceDeviceId({
    routeDeviceId,
    headerDeviceId: remoteHeaderSelectedDeviceId,
    scopeDeviceId: remoteScopeDeviceId,
  });
  const isRemoteScopedPage = Boolean(
    forcedReferenceId || remoteScopeDeviceId?.trim() || routeDeviceId?.trim()
  );
  const workspaceState = useWorkspace({ forcedReferenceId });
  const routedManagedWorkspace = React.useMemo<AglitWorkspace | null>(() => {
    const metadataDevices = selectRemoteDeviceMetadataCandidates(
      remoteHeaderDevices,
      selectedRemoteDeviceId
    );
    for (const device of metadataDevices) {
      const managedWorkspaces = Array.isArray(device.managedWorkspaces)
        ? device.managedWorkspaces
        : [];
      const resolvedReferenceId = resolveRemoteManagedWorkspaceReference(device, forcedReferenceId);
      const normalizedReferenceId = resolvedReferenceId?.trim().toLowerCase() || '';
      if (!normalizedReferenceId) {
        continue;
      }
      const managedWorkspace = managedWorkspaces.find(workspace => {
        const workspaceId = workspace.workspaceId?.trim().toLowerCase() || '';
        const slug = workspace.slug?.trim().toLowerCase() || '';
        return workspaceId === normalizedReferenceId || slug === normalizedReferenceId;
      });
      if (!managedWorkspace) {
        continue;
      }
      const codeWorkspace = workspaceState.workspaces.find(workspace => {
        const ids = [workspace.id, workspace.slug, resolveWorkspaceCanonicalId(workspace)]
          .filter((value): value is string => typeof value === 'string')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean);
        return ids.includes(normalizedReferenceId);
      });
      const codeExamplePhrases = Array.isArray(codeWorkspace?.primaryAssistantExamplePhrases)
        ? codeWorkspace.primaryAssistantExamplePhrases.filter(
            (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
          )
        : [];
      const managedExamplePhrases = Array.isArray(managedWorkspace.primaryAssistantExamplePhrases)
        ? managedWorkspace.primaryAssistantExamplePhrases.filter(
            (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
          )
        : [];
      const workspaceId = managedWorkspace.workspaceId?.trim() || resolvedReferenceId;
      if (!workspaceId) continue;
      const label =
        managedWorkspace.displayName?.trim() ||
        managedWorkspace.companyName?.trim() ||
        managedWorkspace.slug?.trim() ||
        'Workspace';
      return {
        id: workspaceId,
        label,
        ...(managedWorkspace.slug?.trim() ? { slug: managedWorkspace.slug.trim() } : {}),
        ...(managedWorkspace.taskIdPrefix?.trim()
          ? { taskIdPrefix: managedWorkspace.taskIdPrefix.trim() }
          : {}),
        ...(managedWorkspace.companyId?.trim()
          ? { companyId: managedWorkspace.companyId.trim() }
          : {}),
        ...(managedWorkspace.organizationId?.trim()
          ? { organizationId: managedWorkspace.organizationId.trim() }
          : {}),
        ...(managedWorkspace.teamId?.trim() ? { teamId: managedWorkspace.teamId.trim() } : {}),
        ...(managedWorkspace.companyName?.trim()
          ? { companyName: managedWorkspace.companyName.trim() }
          : {}),
        ...(managedWorkspace.organizationName?.trim()
          ? { organizationName: managedWorkspace.organizationName.trim() }
          : {}),
        ...(managedWorkspace.teamName?.trim()
          ? { teamName: managedWorkspace.teamName.trim() }
          : {}),
        ...(managedWorkspace.companyLogoUrl?.trim()
          ? { companyLogoUrl: managedWorkspace.companyLogoUrl.trim() }
          : {}),
        ...(Array.isArray(managedWorkspace.remoteAccessAllowedEmailPatterns)
          ? {
              remoteAccessAllowedEmailPatterns:
                managedWorkspace.remoteAccessAllowedEmailPatterns.filter(
                  (pattern): pattern is string =>
                    typeof pattern === 'string' && pattern.trim().length > 0
                ),
            }
          : {}),
        primaryAssistantAgentId:
          normalizePrimaryAssistantAgentId(managedWorkspace.primaryAssistantAgentId) ||
          normalizePrimaryAssistantAgentId(remoteResolvedContext?.resolvedAgentId) ||
          ROOT_AGENT_ID,
        primaryAssistantName:
          managedWorkspace.primaryAssistantName?.trim() ||
          remoteResolvedContext?.resolvedAgentName?.trim() ||
          label,
        primaryAssistantShortDescription:
          managedWorkspace.primaryAssistantShortDescription?.trim() ||
          remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
          '',
        primaryAssistantExamplePhrases:
          codeExamplePhrases.length > 0
            ? codeExamplePhrases
            : managedExamplePhrases.length > 0
              ? managedExamplePhrases
              : (remoteResolvedContext?.resolvedAgentExamplePhrases ?? []),
      };
    }
    return null;
  }, [
    forcedReferenceId,
    remoteHeaderDevices,
    selectedRemoteDeviceId,
    remoteResolvedContext?.resolvedAgentExamplePhrases,
    remoteResolvedContext?.resolvedAgentId,
    remoteResolvedContext?.resolvedAgentName,
    remoteResolvedContext?.resolvedAgentShortDescription,
    workspaceState.workspaces,
  ]);
  const remoteHeaderWorkspaces = React.useMemo(
    () =>
      isRemoteScopedPage
        ? workspaceState.workspaces.filter(workspace => !isDefaultWorkspace(workspace))
        : workspaceState.workspaces,
    [isRemoteScopedPage, workspaceState.workspaces]
  );
  const effectiveRemoteHeaderWorkspaces = React.useMemo(() => {
    if (
      !routedManagedWorkspace ||
      remoteHeaderWorkspaces.some(workspace => workspace.id === routedManagedWorkspace.id)
    ) {
      return remoteHeaderWorkspaces;
    }
    return [routedManagedWorkspace, ...remoteHeaderWorkspaces];
  }, [remoteHeaderWorkspaces, routedManagedWorkspace]);
  const selectedWorkspace = React.useMemo(() => {
    if (routedManagedWorkspace) {
      return routedManagedWorkspace;
    }
    if (
      isRemoteScopedPage &&
      !forcedReferenceId &&
      isDefaultWorkspace(workspaceState.selectedWorkspace)
    ) {
      return effectiveRemoteHeaderWorkspaces[0] ?? workspaceState.selectedWorkspace;
    }
    return workspaceState.selectedWorkspace;
  }, [
    effectiveRemoteHeaderWorkspaces,
    forcedReferenceId,
    isRemoteScopedPage,
    routedManagedWorkspace,
    workspaceState.selectedWorkspace,
  ]);
  const selectedHeaderWorkspaceId = React.useMemo(() => {
    if (
      forcedReferenceId &&
      effectiveRemoteHeaderWorkspaces.some(workspace => workspace.id === forcedReferenceId)
    ) {
      return forcedReferenceId;
    }
    const matchingWorkspace = effectiveRemoteHeaderWorkspaces.find(
      workspace => workspace.id === selectedWorkspace.id
    );
    return matchingWorkspace?.id ?? effectiveRemoteHeaderWorkspaces[0]?.id ?? selectedWorkspace.id;
  }, [effectiveRemoteHeaderWorkspaces, forcedReferenceId, selectedWorkspace.id]);
  const headerWorkspaces = React.useMemo(
    () =>
      effectiveRemoteHeaderWorkspaces.some(workspace => workspace.id === selectedWorkspace.id)
        ? effectiveRemoteHeaderWorkspaces
        : [...effectiveRemoteHeaderWorkspaces, selectedWorkspace],
    [effectiveRemoteHeaderWorkspaces, selectedWorkspace]
  );
  const isDefaultSelectedWorkspace = isDefaultWorkspace(selectedWorkspace);
  const canonicalSelectedWorkspaceId = isDefaultSelectedWorkspace
    ? null
    : resolveWorkspaceCanonicalId(selectedWorkspace);
  const workspaceId = forcedReferenceId || canonicalSelectedWorkspaceId || null;
  const deviceId = selectedRemoteDeviceId;
  const primaryAgentId =
    normalizePrimaryAssistantAgentId(selectedWorkspace.primaryAssistantAgentId) ||
    normalizePrimaryAssistantAgentId(remoteResolvedContext?.resolvedAgentId) ||
    ROOT_AGENT_ID;
  const primaryAgentName =
    selectedWorkspace.primaryAssistantName?.trim() ||
    remoteResolvedContext?.resolvedAgentName?.trim() ||
    selectedWorkspace.label ||
    'Aglit';
  const source = forcedReferenceId ? (routeWorkspaceId?.trim() ? 'route' : 'scope') : 'workspace';

  React.useEffect(() => {
    syncSelection({
      workspaceId,
      deviceId,
      primaryAgentId,
      primaryAgentName,
      selectedWorkspaceId: selectedWorkspace.id,
      headerWorkspaceId: selectedHeaderWorkspaceId,
      source,
    });
  }, [
    deviceId,
    primaryAgentId,
    primaryAgentName,
    selectedHeaderWorkspaceId,
    selectedWorkspace.id,
    source,
    syncSelection,
    workspaceId,
  ]);

  return {
    ...workspaceState,
    selectedWorkspace,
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
