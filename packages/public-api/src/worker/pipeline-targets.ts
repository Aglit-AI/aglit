import roster from '../../../pipeline-app/data/team-device-roster.json';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
const registered = normalizeManagedDeviceRegistry(registry);
type ReleaseTeam = { id: string; name: string; managerDeviceId: string; icDeviceIds: string[]; rolloutChannel?: string };
const workspaces = roster.workspaces as Array<{ employeeTeams?: ReleaseTeam[] }>;

/** Private release targets come from operator inventory, never product defaults. */
export function pipelineTargets() {
  return workspaces.flatMap(workspace => (workspace.employeeTeams ?? [])
    .filter(team => team.rolloutChannel === 'canary' || team.rolloutChannel === 'production')
    .map(team => ({ teamId: team.id, name: team.name, channel: team.rolloutChannel as 'canary' | 'production',
      devices: [team.managerDeviceId, ...team.icDeviceIds].map(id => {
        const matches = registered.filter(device => device.deviceId === id && device.rolloutEnabled === true && device.runtimeTarget !== 'host');
        if (matches.length !== 1 || !matches[0].dns) throw new Error('Pipeline device binding missing: ' + id);
        const device = matches[0];
        return { deviceId: id, name: device.deviceName, platform: device.platform, host: device.rolloutHostDns || device.dns };
      }),
    })));
}
