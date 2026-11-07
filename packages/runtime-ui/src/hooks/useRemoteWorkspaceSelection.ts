import React from 'react';
import { runtimeAPI } from '../api/runtime-api';
import { isElectronDesktopContext } from '../config/app-execution-context';

import { isPrivateNativeRuntimeView, mobileNativeRuntimeEmployeeId, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { customerHostConfiguredEmployeeId } from '../api/customer-host-transport';

import {
  type AglitWorkspace,
  isDefaultWorkspace,
  normalizePrimaryAssistantEmployeeId,
  resolveWorkspaceCanonicalId,
} from '../components/aglit/aglitWorkspaceModel';
import { ROOT_EMPLOYEE_ID } from '../components/chat/dialog/types';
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
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const syncSelection = useRemoteWorkspaceSelectionStore(state => state.syncSelection);

  const forcedReferenceId = React.useMemo<string | null>(() => null, []);
  const selectedRemoteDeviceId = resolveRemoteWorkspaceDeviceId({
    routeDeviceId,
    headerDeviceId: remoteHeaderSelectedDeviceId,
    scopeDeviceId: remoteScopeDeviceId,
  });
  const isRemoteScopedPage = !isPrivateNativeRuntimeView() && Boolean(
    forcedReferenceId || remoteScopeDeviceId?.trim() || routeDeviceId?.trim()
  );
  const workspaceState = useWorkspace({ forcedReferenceId });
  const [installedEmployee, setInstalledEmployee] = React.useState<{id: string; name: string} | null>(null);
  React.useEffect(() => {
    if (!isElectronDesktopContext() || isRemoteScopedPage) return;
    let active = true;
    void runtimeAPI.listAgents().then(metadata => {
      const employee = metadata.agents?.find(agent => agent.id === metadata.installedEmployeeId);
      if (active && metadata.success && employee && employee.id !== ROOT_EMPLOYEE_ID)
        setInstalledEmployee({id: employee.id, name: employee.name});
    }).catch(() => {});
    return () => { active = false; };
  }, [isRemoteScopedPage]);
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
        primaryAssistantEmployeeId:
          normalizePrimaryAssistantEmployeeId(managedWorkspace.primaryAssistantEmployeeId) ||
          normalizePrimaryAssistantEmployeeId(remoteResolvedContext?.resolvedEmployeeId) ||
          ROOT_EMPLOYEE_ID,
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
    remoteResolvedContext?.resolvedEmployeeId,
    remoteResolvedContext?.resolvedAgentName,
    remoteResolvedContext?.resolvedAgentShortDescription,
    workspaceState.workspaces,
  ]);
  const remoteHeaderWorkspaces = workspaceState.workspaces;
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
    if (isRemoteScopedPage && !forcedReferenceId) {
      // A personal device does not inherit an unrelated account workspace.
      return workspaceState.workspaces.find(isDefaultWorkspace) ?? workspaceState.selectedWorkspace;
    }
    const selected = workspaceState.selectedWorkspace;
    return !isRemoteScopedPage && installedEmployee && isDefaultWorkspace(selected)
      ? {...selected, primaryAssistantEmployeeId: installedEmployee.id,
          primaryAssistantName: installedEmployee.name} : selected;
  }, [
    installedEmployee,
    effectiveRemoteHeaderWorkspaces,
    forcedReferenceId,
    isRemoteScopedPage,
    routedManagedWorkspace,
    workspaceState.selectedWorkspace,
    workspaceState.workspaces,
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
    return matchingWorkspace?.id ?? selectedWorkspace.id;
  }, [effectiveRemoteHeaderWorkspaces, forcedReferenceId, selectedWorkspace.id]);
  const headerWorkspaces = React.useMemo(
    () =>
      effectiveRemoteHeaderWorkspaces.some(workspace => workspace.id === selectedWorkspace.id)
        ? effectiveRemoteHeaderWorkspaces
        : [...effectiveRemoteHeaderWorkspaces, selectedWorkspace],
    [effectiveRemoteHeaderWorkspaces, selectedWorkspace]
  );
  const hostEmployeeId = customerHostConfiguredEmployeeId();
  const hostDeviceId = hostEmployeeId ? `agent:${hostEmployeeId}` : null;
  // An admitted local Host uses the same presentation selector as its employee
  // picker. Keep an explicit remote selection instead of redirecting its settings.
  const deviceId = mobileNativeRuntimeDeviceId() ?? selectedRemoteDeviceId ?? hostDeviceId;
  const primaryEmployeeId = mobileNativeRuntimeEmployeeId() ||
    (!isRemoteScopedPage ? installedEmployee?.id : null) ||
    (deviceId === hostDeviceId ? hostEmployeeId : null) ||
    normalizePrimaryAssistantEmployeeId(remoteResolvedContext?.deviceId === deviceId ? remoteResolvedContext.resolvedEmployeeId : null) ||
    normalizePrimaryAssistantEmployeeId(selectedWorkspace.primaryAssistantEmployeeId) ||
    ROOT_EMPLOYEE_ID;
  const primaryAgentName =
    (!isRemoteScopedPage ? installedEmployee?.name : null) ||
    selectedWorkspace.primaryAssistantName?.trim() ||
    remoteResolvedContext?.resolvedAgentName?.trim() ||
    selectedWorkspace.label ||
    'Aglit';
  const source = 'workspace' as const;

  React.useEffect(() => {
    syncSelection({
      deviceId,
      primaryEmployeeId,
      primaryAgentName,
      source,
    });
  }, [
    deviceId,
    primaryEmployeeId,
    primaryAgentName,
    source,
    syncSelection,
  ]);

  return {
    ...workspaceState,
    selectedWorkspace,
    forcedReferenceId,
    isRemoteScopedPage,
    headerWorkspaces,
    selectedHeaderWorkspaceId,
    deviceId,
    primaryEmployeeId,
    primaryAgentName,
    source,
  };
}
