import workspaces from '../../../pipeline/data/generated-enterprise-workspaces.json';
import registry from '../../../pipeline/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { buildManagedDeviceAgentEmailBoxes } from './managed-device-email-boxes';
import { normalizeRemoteAccessAllowedEmailPatterns } from './remote-access/email-access-policy';

export type TeamDefinition = {
  teamId: string;
  teamName: string;
  companyId: string;
  managerName: string;
  managerEmail: string;
  managerMailboxEmail?: string;
  isDemo?: boolean;
  deviceIds: string[];
  initialAdmins: string[];
  initialPatterns: { id: string; pattern: string; grandfathered: true; deviceIds: string[] }[];
};
const devices = normalizeManagedDeviceRegistry(registry);
/** Trusted deployment metadata seeds once. Request IDs, email domains and claimed roles never seed admins. */
export const TEAM_ACCESS_CATALOG: TeamDefinition[] = workspaces.workspaces.flatMap(workspace =>
  (workspace.employeeTeams ?? []).map(team => {
    const deviceIds = [team.managerDeviceId, ...team.icDeviceIds];
    const manager = devices.find(device => device.deviceId === team.managerDeviceId);
    const managerName = manager?.deviceName;
    if (!managerName || !workspace.companyId) throw new Error('Team manager identity missing');
    const patterns = new Map<string, TeamDefinition['initialPatterns'][number]>();
    for (const deviceId of deviceIds) {
      const device = devices.find(entry => entry.deviceId === deviceId);
      for (const pattern of normalizeRemoteAccessAllowedEmailPatterns(
        device?.remoteAccessAllowedEmailPatterns
      )) {
        const existing = patterns.get(pattern);
        if (existing) existing.deviceIds.push(deviceId);
        else
          patterns.set(pattern, {
            id: `legacy:${pattern}`,
            pattern,
            grandfathered: true,
            deviceIds: [deviceId],
          });
      }
    }
    return {
      teamId: team.id,
      teamName: team.name,
      companyId: workspace.companyId,
      isDemo:
        workspace.isDemoComputer === true ||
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
      initialPatterns: [...patterns.values()],
    };
  })
);
export const teamDefinition = (teamId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.teamId === teamId);
export const teamForDevice = (deviceId: string) =>
  TEAM_ACCESS_CATALOG.find(team => team.deviceIds.includes(deviceId));
