import { employeeProfileForWorkspace } from '../employee-team-presentation';

/** Bind auth routing after the caller has authorized the device/workspace. */
export const applyEmployeeAuthAgent = (target: URL, workspaceId: string | null) => {
  const deviceId = target.searchParams.get('deviceId');
  if (!deviceId || !workspaceId) return;
  const profile = employeeProfileForWorkspace(deviceId, workspaceId);
  if (profile) target.searchParams.set('agentId', profile.primaryAssistantAgentId);
};

/** Keep duplicate resolved fields consistent only for the selected employee. */
export const alignResolvedEmployeeAuthContext = (
  payload: Record<string, unknown>,
  context: Record<string, unknown>
): Record<string, unknown> => {
  const selectedDeviceId = typeof payload.selectedDeviceId === 'string' ? payload.selectedDeviceId.trim() : '';
  const resolvedDeviceId = typeof payload.deviceId === 'string' ? payload.deviceId.trim() : '';
  if (selectedDeviceId && resolvedDeviceId && selectedDeviceId !== resolvedDeviceId) return payload;
  const deviceId = selectedDeviceId || resolvedDeviceId;
  const workspaceId = typeof context.workspaceId === 'string' ? context.workspaceId : '';
  const profile = employeeProfileForWorkspace(deviceId, workspaceId);
  if (
    !profile ||
    profile.primaryAssistantAgentId !== context.primaryAssistantAgentId ||
    payload.resolvedAgentId !== context.primaryAssistantAgentId
  ) {
    return payload;
  }
  return {
    ...payload,
    resolvedAgentName: context.primaryAssistantName,
    resolvedAgentShortDescription: context.primaryAssistantShortDescription,
    resolvedAgentExamplePhrases: context.primaryAssistantExamplePhrases,
  };
};

/** Presentation only: the caller must authorize the device and workspace first. */
export const resolveEmployeeAuthContext = (
  device: { deviceId: string; deviceName?: string },
  workspaceId: string
) => {
  const profile = employeeProfileForWorkspace(device.deviceId, workspaceId);
  if (!profile) return undefined;
  return {
    ...profile,
    primaryAssistantName: device.deviceName?.trim() || '',
    primaryAssistantShortDescription: profile.primaryAssistantShortDescription ?? '',
    primaryAssistantExamplePhrases: profile.primaryAssistantExamplePhrases ?? [],
  };
};
