'use strict';
const {listModelConnections} = require('./model-connections.cjs');

// Read-only completion checks shared by installed and source setup. A running
// process is not proof of a usable model or an enrolled remote connection.
async function verifySetup(control, {name, connectionId, anywhereAccess = false, deferModelCheck = false, allowUnavailableDiscovery = false, localOnly = false} = {}) {
  const state = await control('status');
  if (state.running !== true) throw Error('Desktop is not running. Rerun aglit init to resume.');
  if (name !== undefined && state.name !== name) throw Error('Computer name did not persist. Rerun aglit init.');
  const permissions = state.permissions?.permissions || state.permissions;
  if (permissions?.supported && (permissions.screenRecording !== 'granted' || permissions.accessibility !== 'granted'))
    throw Error('Screen Recording or Accessibility permission is missing. Grant it in System Settings and rerun aglit init.');
  if (anywhereAccess && (!state.email || state.enabled !== true || state.connected !== true || !state.deviceId))
    throw Error('Anywhere Access is not connected. Complete sign-in and approve Anywhere Access in desktop settings, then rerun aglit init.');
  const selection = deferModelCheck ? null : (await listModelConnections(control, localOnly)).selection;
  const modelDeferred = !selection || allowUnavailableDiscovery && selection.status === 'discovery-unavailable';
  if (!modelDeferred && (selection.status !== 'selected' || !selection.connection_id ||
      connectionId && selection.connection_id !== connectionId))
    throw Error('The saved model connection is not ready. Run aglit models list, reconnect the selected account, then rerun aglit init.');
  return {...state, setup: {complete: true, scope: anywhereAccess ? 'anywhere-access' : 'local',
    ...(modelDeferred ? {modelStatus: 'deferred', modelConnectionId: connectionId ?? null} : {modelConnectionId: selection.connection_id}),
    endToEndAcceptance: 'not-checked'}};
}

async function completeAnywhereAccess(control, ui, state, {interactive, delay = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  if (!state.email) throw Error('Sign in to Aglit before setting up Anywhere Access.');
  const ownerEmail = state.email, deviceId = state.deviceId;
  if (state.enabled !== true) {
    const window = await control('window', {mode: 'headed'});
    const pending = {...state, ...window, requiresLocalApproval: true,
      setup: {complete: false, scope: 'anywhere-access', nextAction: 'approve-anywhere-access-in-local-settings'}};
    ui.info('Open Settings > Anywhere Access in the desktop app, turn it on, and review the approval request. Setup will verify the connection.');
    if (!interactive) return pending;
  }
  return ui.step('Verify Anywhere Access connection', async () => {
    // An existing registration can use local models while its route recovers.
    // First-time enabling retains the full local approval window.
    let deadline = Date.now() + (state.enabled === true ? 15000 : interactive ? 5 * 60000 : 30000);
    const readStatus = async () => {
      const current = await control('status');
      if (current.email !== ownerEmail || deviceId && current.deviceId !== deviceId)
        throw Object.assign(Error('The setup account or device changed. Existing access was preserved; rerun aglit init.'), { setupIdentityChanged: true });
      return current;
    };
    let latest = state;
    let enrollmentChecked = false;
    while (Date.now() < deadline) {
      const current = latest = await readStatus();
      if (interactive && !enrollmentChecked && current.enabled === true && current.deviceId && current.teamRegistrationVersion === 1) {
        const started = Date.now();
        let enrollmentComplete = false;
        try {
          enrollmentComplete = await require('./setup-team.cjs').verifySetupTeamEnrollment(control, ui, current, readStatus);
        } catch (error) {
          if (error?.setupIdentityChanged || error?.cancelled) throw error;
        }
        if (!enrollmentComplete) {
          const fresh = await readStatus();
          if (fresh.teamId !== current.teamId || fresh.enabled !== current.enabled)
            throw Object.assign(Error('The computer or its Anywhere Access settings changed. Rerun aglit init to continue.'), { setupIdentityChanged: true });
          ui.info('Anywhere Access verification is incomplete. Continue with models on this computer, then rerun aglit init to finish verification.');
          return {...fresh, setup: {complete: false, scope: 'anywhere-access',
            nextAction: 'finish-anywhere-access-setup'}};
        }
        enrollmentChecked = true;
        deadline += Date.now() - started;
        continue;
      }
      if (current.enabled === true && current.connected === true && current.deviceId) {
        if (interactive && current.requireTwoFactor !== false)
          await require('./access-codes.cjs').showAccessCodes(control, ui);
        return current;
      }
      await delay(1500);
    }
    if (interactive && latest.enabled === true) await require('./access-codes.cjs').showAccessCodes(control, ui);
    return {...latest, requiresLocalApproval: latest.enabled !== true, setup: {complete: false, scope: 'anywhere-access',
      nextAction: latest.enabled !== true ? 'approve-anywhere-access-in-local-settings' : 'finish-anywhere-access-setup'}};
  });
}
module.exports = {verifySetup, completeAnywhereAccess};
