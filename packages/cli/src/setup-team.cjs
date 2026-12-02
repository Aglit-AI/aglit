'use strict';

// Older servers identify the personal team through its legacy ID.
const isPersonal = team => team.kind === 'personal' || (team.kind === undefined && team.teamId.startsWith('personal:'));

async function chooseSetupTeam(control, ui, state, interactive) {
  if (!interactive || !state.email || state.teamRegistrationVersion !== 1) return;
  let teams;
  try {
    const catalog = await ui.step('Load teams for this account', () => control('teams'));
    if (catalog.partial || !Array.isArray(catalog.teams)) throw Error('Team catalog unavailable');
    teams = catalog.teams;
  } catch {
    ui.info('Teams could not be loaded. Setup will keep the current registration or use Personal Team for a new computer.');
    return;
  }

  const current = teams.find(team => team.agents.some(agent => agent.deviceId === state.deviceId));
  if (current && !current.canManageDevices) {
    ui.selection('Current team', current.teamName);
    return;
  }

  const eligible = teams.filter(team => team.canManage && team.canManageDevices);
  const defaultTeam = eligible.find(isPersonal);
  const ordered = defaultTeam ? [defaultTeam, ...eligible.filter(team => team !== defaultTeam)] : eligible;
  if (!ordered.length) {
    ui.info('Sign in again to provision your default team before registering a computer.');
    return;
  }
  const options = ordered.map(team => ({
    id: team.teamId,
    label: team.teamName,
    ...(team.teamId !== current?.teamId && team.members?.filter(member => member.status === 'accepted').length > 1
      ? { hint: 'Everyone on this team will have access to this computer.' }
      : {}),
  }));
  const teamId = await ui.registrationTeam(options, current?.teamId || options[0].id);
  return { teamId, personal: teamId === defaultTeam?.teamId, sourceTeamId: current?.teamId, accountEmail: state.email, deviceId: state.deviceId };
}

async function registerSetupTeam(control, ui, state, selection) {
  if (!selection) return;
  if (selection.accountEmail !== state.email || selection.deviceId && selection.deviceId !== state.deviceId)
    throw Error('The setup account or computer changed. Rerun aglit init to choose its team.');
  const { teamId, sourceTeamId, accountEmail } = selection;
  return ui.step('Verify computer team registration', () => control('register-team', {
    teamId, deviceId: state.deviceId, accountEmail, ...(sourceTeamId ? { sourceTeamId } : {}),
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

module.exports = { chooseSetupTeam, registerSetupTeam, verifySetupTeamEnrollment };
