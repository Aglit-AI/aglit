'use strict';

const teamId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const deviceId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/.test(value);
const requestId = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const email = value => typeof value === 'string' && value.length <= 254 && /^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/.test(value);

async function transferComputer(command, argument, values, control, ui) {
  if (command === 'team-transfer-request') {
    if (!teamId(values['source-team']) || !teamId(values.team) || values['source-team'] === values.team)
      throw Error('Use aglit teams transfer request --source-team SOURCE_TEAM_ID --team DESTINATION_TEAM_ID.');
    const result = await control(command, { sourceTeamId: values['source-team'], targetTeamId: values.team });
    ui.result(result);
    ui.finish('Give the request ID to the source team owner for approval');
    return;
  }
  if (command === 'team-transfer-approve') {
    if (!requestId(argument) || !deviceId(values.device) || !email(values.to) ||
        typeof values.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(values.fingerprint))
      throw Error('Use aglit teams transfer approve REQUEST_ID --device DEVICE_ID --to OWNER_EMAIL --fingerprint FINGERPRINT.');
    const result = await control(command, {
      requestId: argument, deviceId: values.device, recipientEmail: values.to, fingerprint: values.fingerprint,
      leaveSourceWithoutManager: String(values['leave-source-without-manager'] === true),
    });
    ui.result(result);
    ui.finish('Transfer approved. Finish enrollment on the original computer');
    return;
  }
  if (!teamId(values.team)) throw Error('Use aglit teams transfer finish --team DESTINATION_TEAM_ID.');
  const current = await control('status');
  if (!current.email || !deviceId(current.deviceId)) throw Error('Sign in as the destination owner on the original computer.');
  // Check the approved directory assignment before enabling remote access.
  const catalog = await control('teams');
  const target = catalog.teams?.find(team => team.teamId === values.team && team.canManageDevices &&
    team.agents.some(agent => agent.deviceId === current.deviceId));
  if (catalog.partial || !target) throw Error('The source team owner must approve this computer’s transfer first.');
  if (!current.enabled) await ui.step('Enable Anywhere Access', () => control('enable', { requireTwoFactor: 'true' }));
  const registered = await control('register-team', {
    teamId: target.teamId, accountEmail: current.email, deviceId: current.deviceId,
  });
  const status = await control('status');
  ui.result({ ...registered, deviceId: current.deviceId, connected: status.connected === true });
  ui.finish(status.connected ? 'Computer transfer complete' : 'Computer transferred. Its remote connection is unavailable');
}
module.exports = { transferComputer };
