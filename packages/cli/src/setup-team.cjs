'use strict';

const personal = { id: 'personal', label: 'Personal Team' };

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
  const defaultTeam = eligible.find(team => team.teamId.startsWith('personal:'));
  const options = [
    defaultTeam ? { id: defaultTeam.teamId, label: defaultTeam.teamName } : personal,
    ...eligible.filter(team => !team.teamId.startsWith('personal:'))
      .map(team => ({ id: team.teamId, label: team.teamName })),
  ];
  const teamId = await ui.registrationTeam(options, current?.teamId || options[0].id);
  return { teamId, sourceTeamId: current?.teamId, accountEmail: state.email, deviceId: state.deviceId };
}

module.exports = { chooseSetupTeam };
