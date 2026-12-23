'use strict';

async function confirmSetupTeam(control, ui, state, interactive) {
  if (!interactive || !state.email || state.teamRegistrationVersion !== 1) return;
  let assigned;
  try {
    const catalog = await ui.step('Load teams for this account', () => control('teams'));
    if (catalog.partial || !Array.isArray(catalog.teams)) throw Error('Team catalog unavailable');
    assigned = catalog.teams.filter(team => team.agents.some(agent => agent.deviceId === state.deviceId));
  } catch {
    throw Error('Could not verify the team assignment. Access was left on. Run aglit teams check before retrying init.');
  }
  if (assigned.length !== 1) throw Error('No unique assignment for this computer. Check its device ID in Teams.');
  const [{ teamId, kind, managerDeviceId, agents }] = assigned;
  // Matches LOCAL_SETUP_WAIT_MS and the “Aglit team setup” window in computer-account-control.ts.
  const startsRoster = kind === 'managed' && managerDeviceId === state.deviceId && agents.length === 1;
  if (startsRoster) {
    ui.info('A window titled “Aglit team setup” is now open on this computer\'s own desktop, asking “Start the roster for ' + teamId + '?”.');
    ui.info('On a virtual machine it shows on the VM\'s own screen, not in this terminal. It waits 2 minutes.');
    ui.info('Check the team and computer IDs, then choose “Confirm this computer”.');
  }
  try {
    return await ui.step('Verify current computer team', () => control('register-team', {
      teamId, sourceTeamId: teamId, deviceId: state.deviceId, accountEmail: state.email,
    }));
  } catch (error) {
    if (startsRoster && /Native command timed out/.test(error?.message || ''))
      throw Error('Timed out waiting for the “Start the roster for ' + teamId + '?” window (Aglit team setup) on this computer\'s own desktop. ' +
        'On a virtual machine it opens on the VM\'s own screen. Open that screen, run aglit init again and choose “Confirm this computer”.');
    throw error;
  }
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
    if (current.deviceId !== state.deviceId || (current.enabled !== true && current.clientEnrolled !== true) || current.teamId !== state.teamId)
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

module.exports = { confirmSetupTeam, verifySetupTeamEnrollment };
