import { parseWorkspaceConfiguration } from '@aglit-ai/types/workspace-configuration';
import workspace from '../../../pipeline-app/workspaces/aglit/src/workspace.json';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
const registered = normalizeManagedDeviceRegistry(registry);
export function pipelineTargets() {
  return [{ id: 'aglit-squad', channel: 'canary' }, { id: 'demo-team', channel: 'production' }, { id: 'family-assistant', channel: 'production' }].map(({ id: teamId, channel }) => {
    const matches = parseWorkspaceConfiguration(workspace).teams.filter(team => team.id === teamId);
    if (matches.length !== 1) throw new Error('Pipeline team binding missing or ambiguous: ' + teamId);
    const team = matches[0];
    return { teamId: team.id, name: team.name, channel,
      devices: [team.managerDeviceId, ...team.icDeviceIds].map(id => {
        const devices = registered.filter(device => device.deviceId === id && device.rolloutEnabled === true && device.runtimeTarget !== 'host');
        if (devices.length !== 1 || !devices[0].dns) throw new Error('Pipeline device binding missing: ' + id);
        const device = devices[0];
        return { deviceId: id, name: device.deviceName, platform: device.platform, host: device.rolloutHostDns || device.dns };
      }) };
  });
}
