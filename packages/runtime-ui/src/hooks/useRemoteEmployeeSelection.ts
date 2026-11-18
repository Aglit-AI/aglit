import React from 'react';
import { useNativeWorkspaceStore } from '../stores/nativeWorkspaceStore';
import { useQuery } from '@tanstack/react-query';
import { p1_systemTools } from '../generated/tool-client';
import { isPrivateNativeRuntimeView, mobileNativeRuntimeEmployeeId, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { customerHostConfiguredEmployeeId } from '../api/customer-host-transport';
import { useAgentStore } from '../stores/agentStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useInstalledRuntimeEmployee } from './useInstalledRuntimeEmployee';

/** Presentation follows the selected device's authenticated employee; package metadata grants nothing. */
export function useRemoteEmployeeSelection() {
  const nativePeer = useNativeWorkspaceStore(state => state.selected);
  const headerDeviceId = useRemoteBootstrapStore(state => state.remoteHeaderSelectedDeviceId);
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const scopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const context = useRemoteScopeStore(state => state.activeContext);
  const authReady = useRemoteScopeStore(state => state.authReady);
  const authEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const [refreshing, setRefreshing] = React.useState(false);
  const isRemoteScopedPage = Boolean(nativePeer) || !isPrivateNativeRuntimeView() && Boolean(routeDeviceId || scopeDeviceId);
  const installed = useInstalledRuntimeEmployee(!isRemoteScopedPage);
  const hostEmployeeId = customerHostConfiguredEmployeeId();
  const hostDeviceId = hostEmployeeId ? `agent:${hostEmployeeId}` : null;
  const deviceId = nativePeer?.deviceId ?? mobileNativeRuntimeDeviceId() ?? routeDeviceId ?? headerDeviceId ?? scopeDeviceId ?? hostDeviceId;
  const verifiedContext = context?.deviceId === deviceId ? context : null;
  const metadata = useQuery({
    queryKey: ['selected-device-employee', authEpoch, deviceId],
    enabled: Boolean(isRemoteScopedPage && deviceId && scopeDeviceId === deviceId && authReady),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const result = await p1_systemTools.system({action: 'get_device_metadata'},
        'Read selected employee', {deviceId: deviceId!, persistExecution: false});
      const identity = result.data as {deviceId?: unknown; employeeId?: unknown; deviceName?: unknown} | undefined;
      if (!result.success || result.isError || identity?.deviceId !== deviceId ||
          typeof identity.employeeId !== 'string' || !identity.employeeId.trim() ||
          typeof identity.deviceName !== 'string' || !identity.deviceName.trim())
        throw new Error('Selected employee identity unavailable');
      return {employeeId: identity.employeeId.trim(), name: identity.deviceName.trim()};
    },
  });
  const primaryEmployeeId = nativePeer?.agent.id || mobileNativeRuntimeEmployeeId() ||
    (!isRemoteScopedPage ? installed?.id : null) ||
    (deviceId === hostDeviceId ? hostEmployeeId : null) ||
    metadata.data?.employeeId || verifiedContext?.resolvedEmployeeId || '';
  const agent = agents.find(entry => entry.id === primaryEmployeeId);
  const device = devices.find(entry => entry.deviceId === deviceId);
  const primaryAgentName = nativePeer?.agent.name || metadata.data?.name || agent?.name || verifiedContext?.resolvedAgentName ||
    (!isRemoteScopedPage ? installed?.name : null) || device?.deviceName || 'Aglit';
  const selectedEmployee = React.useMemo(() => ({
    id: primaryEmployeeId || deviceId || 'local', label: primaryAgentName,
    name: primaryAgentName,
    shortDescription: agent?.shortDescription || verifiedContext?.resolvedAgentShortDescription || '',
    examplePhrases: verifiedContext?.resolvedAgentExamplePhrases || [],
    teamId: device?.employeeTeam?.id,
    companyId: device?.companyId, organizationId: device?.organizationId,
  }), [primaryEmployeeId, deviceId, primaryAgentName, agent?.shortDescription,
    verifiedContext?.resolvedAgentShortDescription, verifiedContext?.resolvedAgentExamplePhrases,
    device?.employeeTeam?.id, device?.companyId, device?.organizationId]);
  const refreshEmployees = React.useCallback(async () => {
    setRefreshing(true);
    try { await refreshAgents({force: true}); } finally { setRefreshing(false); }
  }, [refreshAgents]);
  return {selectedEmployee, refreshing, refreshEmployees, isRemoteScopedPage,
    deviceId, primaryEmployeeId, primaryAgentName};
}
