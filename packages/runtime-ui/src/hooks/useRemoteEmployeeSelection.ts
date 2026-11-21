import React from 'react';
import { useNativeWorkspaceStore } from '../stores/nativeWorkspaceStore';
import { isPrivateNativeRuntimeView, mobileNativeRuntimeEmployeeId, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { customerHostConfiguredEmployeeId } from '../api/customer-host-transport';
import { useAgentStore } from '../stores/agentStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useInstalledRuntimeEmployee } from './useInstalledRuntimeEmployee';

/** Presentation follows the selected device's authenticated employee; package metadata grants nothing. */
export function useRemoteEmployeeSelection() {
  const nativePeer = useNativeWorkspaceStore(state => state.selected);
  const headerDeviceId = useRemoteBootstrapStore(state => state.remoteHeaderSelectedDeviceId);
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const scopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const context = useRemoteScopeStore(state => state.activeContext);
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const [refreshing, setRefreshing] = React.useState(false);
  const isRemoteScopedPage = Boolean(nativePeer) || !isPrivateNativeRuntimeView() && Boolean(scopeDeviceId || headerDeviceId);
  const installed = useInstalledRuntimeEmployee(!isRemoteScopedPage);
  const hostEmployeeId = customerHostConfiguredEmployeeId();
  const hostDeviceId = hostEmployeeId ? `agent:${hostEmployeeId}` : null;
  const deviceId = nativePeer?.deviceId ?? mobileNativeRuntimeDeviceId() ?? scopeDeviceId ?? headerDeviceId ?? hostDeviceId;
  const verifiedContext = context?.deviceId === deviceId ? context : null;
  const device = devices.find(entry => entry.deviceId === deviceId);
  const primaryEmployeeId = nativePeer?.agent.id || mobileNativeRuntimeEmployeeId() ||
    (!isRemoteScopedPage ? installed?.id : null) ||
    (deviceId === hostDeviceId ? hostEmployeeId : null) ||
    verifiedContext?.resolvedEmployeeId || device?.employeeId || '';
  const agent = agents.find(entry => entry.id === primaryEmployeeId);
  const primaryAgentName = nativePeer?.agent.name || agent?.name || verifiedContext?.resolvedAgentName ||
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
