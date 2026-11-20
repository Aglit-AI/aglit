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
  const options = ordered.map(team => ({ id: team.teamId, label: team.teamName }));
  const teamId = await ui.registrationTeam(options, current?.teamId || options[0].id);
  return { teamId, personal: teamId === defaultTeam?.teamId, sourceTeamId: current?.teamId, accountEmail: state.email, deviceId: state.deviceId };
}

module.exports = { chooseSetupTeam };
