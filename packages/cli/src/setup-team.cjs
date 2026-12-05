'use strict';

async function confirmSetupTeam(control, ui, state, interactive) {
  if (!interactive || !state.email || state.teamRegistrationVersion !== 1) return;
  let assigned;
  try {
    const catalog = await ui.step('Load teams for this account', () => control('teams'));
    if (catalog.partial || !Array.isArray(catalog.teams)) throw Error('Team catalog unavailable');
    assigned = catalog.teams.filter(team => team.agents.some(agent => agent.deviceId === state.deviceId));
  } catch {
    ui.info('Teams could not be loaded. Setup will keep the current registration.');
    return;
  }
  if (assigned.length !== 1) return;
  const [{ teamId }] = assigned;
  return ui.step('Verify current computer team', () => control('register-team', {
    teamId, sourceTeamId: teamId, deviceId: state.deviceId, accountEmail: state.email,
  }));
}

async function verifySetupTeamEnrollment(control, ui, state, readStatus) {
  let catalog;
  try {
    catalog = await control('teams');
  } catch {
    ui.info('Could not look up computers for Anywhere Access verification. Rerun aglit init to retry.');
    return false;
  }
  if (catalog.partial || !Array.isArray(catalog.teams) ||
      catalog.teams.some(team => !team || typeof team.teamId !== 'string' || !Array.isArray(team.agents) ||
        team.agents.some(agent => !agent || typeof agent.deviceId !== 'string'))) return false;
  const assigned = catalog.teams.filter(team => team.agents.some(agent => agent?.deviceId === state.deviceId));
  const [team] = assigned;
  // A personal registration may omit state.teamId; its unique self-membership is authoritative.
  if (assigned.length !== 1 || !team?.teamId || state.teamId && team.teamId !== state.teamId) return false;
  if (!team.agents.some(agent => agent?.deviceId !== state.deviceId)) return true;

  const assertIdentity = async () => {
    const current = await readStatus();
    if (current.deviceId !== state.deviceId || current.enabled !== true || current.teamId !== state.teamId)
      throw Object.assign(Error('The computer or its Anywhere Access settings changed. Rerun aglit init to continue.'), { setupIdentityChanged: true });
  };
  await assertIdentity();
  const enroll = codes => control('enroll-team', { teamId: team.teamId, codes: JSON.stringify(codes) });
  const request = await enroll({});
  if (request.complete) return true;
  const computers = (request.requested ?? []).filter(computer => computer.deviceId !== state.deviceId);
  if (!computers.length)
    throw Error('No other computer received the verification request. Bring a trusted computer online and rerun aglit init.');
  const selected = await ui.enrollmentCode(computers);
  if (!selected) return false;
  const { deviceId, code } = selected;
  await assertIdentity();
  const result = await enroll({ [deviceId]: code });
  if (!result.complete) throw Error('Anywhere Access verification did not complete. Rerun aglit init to request a fresh code.');
  return true;
}

const teamId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const deviceId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/.test(value);
async function transferComputer(command, values, control, ui) {
  if (command === 'team-transfer-request') {
    if (!teamId(values['source-team']) || !teamId(values.team) || values['source-team'] === values.team)
      throw Error('Use aglit teams transfer request --source-team SOURCE_TEAM_ID --team DESTINATION_TEAM_ID.');
    const result = await control(command, { sourceTeamId: values['source-team'], targetTeamId: values.team });
    ui.result(result);
    ui.finish('Give the receipt to the source team owner. They approve it in Teams from their personal browser.');
    return;
  }
  if (!teamId(values.team)) throw Error('Use aglit teams transfer finish --team DESTINATION_TEAM_ID.');
  const current = await control('status');
  if (!current.email || !deviceId(current.deviceId)) throw Error('Sign in as the destination owner on the original computer.');
  // Check the approved directory assignment before enabling remote access.
  const catalog = await control('teams');
  const target = catalog.teams?.find(team => team.teamId === values.team &&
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

module.exports = { transferComputer, confirmSetupTeam, verifySetupTeamEnrollment };
