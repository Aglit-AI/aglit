import type { TeamDefinition } from '../../../../../public-api/src/worker/team-access-catalog-shared';
import { normalizeManagedDeviceRegistry } from '../../../../../public-api/src/worker/managed-device-registry-types';
import { managedRuntimeRegistry, managedRuntimeWorkspaces } from '../core/managed-runtime-data';

type Workspace = {
  companyId?: string;
  workspaceId: string;
  displayName: string;
  employeeTeams?: Array<{ id: string; name: string; managerDeviceId: string; icDeviceIds: string[] }>;
  deviceAssignments?: Array<{ employeeId: string; primaryLaptopDeviceId: string }>;
  retiredEmployeeDeviceIds?: string[];
};

/** Additional local target binding after verified worker authorization. This
 * profile never supplies the server's account teams or grants membership. */
export function projectManagedInvitationTeam(
  teamId: string,
  workspaces: readonly Workspace[],
  registry: unknown
): TeamDefinition | undefined {
  const matches = workspaces.flatMap(workspace =>
    (workspace.employeeTeams ?? []).filter(team => team.id === teamId).map(team => ({ workspace, team }))
  );
  if (!matches.length) return undefined;
  if (matches.length !== 1) throw Error('Ambiguous local invitation target');
  const { workspace, team } = matches[0];
  const devices = normalizeManagedDeviceRegistry(registry);
  const deviceIds = [team.managerDeviceId, ...team.icDeviceIds];
  const assignments = (workspace.deviceAssignments ?? []).filter(entry =>
    entry.primaryLaptopDeviceId === team.managerDeviceId
  );
  if (!workspace.companyId || new Set(deviceIds).size !== deviceIds.length ||
      deviceIds.some(id => devices.filter(device => device.deviceId === id).length !== 1) ||
      workspace.retiredEmployeeDeviceIds?.includes(team.managerDeviceId) ||
      assignments.length !== 1 || !assignments[0].employeeId?.trim())
    throw Error('Canonical local invitation target unavailable');
  const manager = devices.find(device => device.deviceId === team.managerDeviceId)!;
  const boxes = manager.emailTaskTriggers?.enabled === true
    ? (manager.agentEmailBoxes ?? []).filter(box => box.employeeId === assignments[0].employeeId) : [];
  if (boxes.length > 1) throw Error('Ambiguous invitation sender');
  const mailbox = boxes[0];
  for (const value of [mailbox?.emailAlias, mailbox?.actualEmail])
    if (value !== undefined && (typeof value !== 'string' || value.length > 254 ||
        !/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(value)))
      throw Error('Invalid invitation sender mailbox');
  return {
    teamId: team.id, teamName: team.name, companyId: workspace.companyId,
    workspaceId: workspace.workspaceId, workspaceName: workspace.displayName,
    managerDeviceId: team.managerDeviceId, managerEmployeeId: assignments[0].employeeId,
    managerName: manager.deviceName,
    managerEmail: mailbox?.emailAlias || `${manager.deviceName.toLowerCase()}@aglit.ai`,
    ...(mailbox?.actualEmail ? { managerMailboxEmail: mailbox.actualEmail } : {}),
    isDemo: deviceIds.some(id => {
      const device = devices.find(entry => entry.deviceId === id)!;
      return device.sourceAccess === 'demo-only' || device.tags?.includes('demo') === true;
    }),
    deviceIds,
    // Only the server's current account policy can authorize administrators.
    initialAdmins: [],
  };
}

export function managedInvitationTeam(teamId: string): TeamDefinition | undefined {
  return projectManagedInvitationTeam(teamId,
    managedRuntimeWorkspaces.workspaces as unknown as Workspace[], managedRuntimeRegistry);
}
