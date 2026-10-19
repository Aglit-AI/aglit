import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { buildManagedDeviceAgentEmailBoxes } from './managed-device-email-boxes';

export type TeamDefinition = {
  teamId: string;
  teamName: string;
  companyId: string;
  workspaceId: string;
  workspaceName: string;
  managerName: string;
  managerEmail: string;
  managerMailboxEmail?: string;
  isDemo?: boolean;
  deviceIds: string[];
  initialAdmins: string[];
};
export type TeamCatalogWorkspace = {
  companyId?: string; workspaceId: string; name: string;
  teams: readonly { id: string; name: string; managerDeviceId: string; icDeviceIds: readonly string[] }[];
};

/** Pure metadata projection; callers supply independently trusted runtime/deployment data. */
export function buildTeamAccessCatalog(
  workspaces: readonly TeamCatalogWorkspace[],
  registry: Parameters<typeof normalizeManagedDeviceRegistry>[0]
): TeamDefinition[] {
  const devices = normalizeManagedDeviceRegistry(registry);
  return workspaces.flatMap(workspace =>
    workspace.teams.map(team => {
      const deviceIds = [team.managerDeviceId, ...team.icDeviceIds];
      if (deviceIds.some(id => devices.filter(device => device.deviceId === id).length !== 1))
        throw new Error('Workspace employee device is unregistered or ambiguous');
      const manager = devices.find(device => device.deviceId === team.managerDeviceId);
      const managerName = manager?.deviceName;
      if (!managerName || !workspace.companyId) throw new Error('Team manager identity missing');
      return {
        teamId: team.id,
        teamName: team.name,
        companyId: workspace.companyId,
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.name,
        isDemo:
          deviceIds.some(deviceId => {
            const device = devices.find(entry => entry.deviceId === deviceId);
            return device?.sourceAccess === 'demo-only' || device?.tags?.includes('demo') === true;
          }),
        managerName,
        managerMailboxEmail: manager && buildManagedDeviceAgentEmailBoxes(manager)?.[0]?.actualEmail,
        managerEmail:
          (manager && buildManagedDeviceAgentEmailBoxes(manager)?.[0]?.emailAlias) ||
          `${managerName.toLowerCase()}@aglit.ai`,
        deviceIds,
        initialAdmins: [
          ...new Set(
            [manager?.remoteAccess?.ownerEmail, manager?.remoteAccess?.registeredByEmail]
              .filter((email): email is string => Boolean(email))
              .map(email => email.trim().toLowerCase())
          ),
        ],
      };
    })
  );
}
