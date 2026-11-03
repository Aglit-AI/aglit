import roster from '../../pipeline-app/data/team-device-roster.json' with { type: 'json' };
import registry from '../../pipeline-app/data/managed-device-registry.json' with { type: 'json' };

// Validate operator inventory structurally; no particular employee, company or device is required.
const ids = new Set();
for (const device of registry) {
  if (!device.deviceId || ids.has(device.deviceId)) throw Error('Missing or duplicate registered device');
  ids.add(device.deviceId);
  if ((device.remoteAccessAllowedEmailPatterns ?? []).length ||
      device.workspaces?.some(workspace => (workspace.remoteAccessAllowedEmailPatterns ?? []).length))
    throw Error('Device access requires explicit account team membership');
}
const workspaces = new Set();
for (const workspace of roster.workspaces) {
  if (!workspace.workspaceId || workspaces.has(workspace.workspaceId)) throw Error('Missing or duplicate workspace identity');
  workspaces.add(workspace.workspaceId);
  for (const team of workspace.employeeTeams ?? []) {
    const members = [team.managerDeviceId, ...team.icDeviceIds];
    if (new Set(members).size !== members.length || members.some(id => !ids.has(id))) throw Error('Team requires distinct registered devices');
  }
}
console.log('[validate-workspaces] PASS: workspace/team inventory and registered device references');
