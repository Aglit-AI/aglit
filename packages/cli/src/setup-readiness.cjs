'use strict';
const {listModelConnections} = require('./model-connections.cjs');

function isEnrolledClient(state) {
  return Boolean(state.email && state.deviceId && state.accountSession) && state.clientEnrolled === true &&
    state.remoteControlEnabled === false && state.enabled === false && state.connected === false;
}

// Read-only completion checks shared by installed and source setup. A running
// process is not proof of a usable model or an enrolled remote connection.
async function verifySetup(control, {name, connectionId, anywhereAccess = false, enrolledClient, deferModelCheck = false, allowUnavailableDiscovery = false, localOnly = false} = {}) {
  const state = await control('status');
  if (state.running !== true) throw Error('Desktop is not running. Rerun aglit init to resume.');
  if (name !== undefined && state.name !== name) throw Error('Computer name did not persist. Rerun aglit init.');
  if (enrolledClient) {
    if (!isEnrolledClient(state) || state.deviceId !== enrolledClient.deviceId || state.email !== enrolledClient.email ||
        state.accountSession !== enrolledClient.accountSession || state.projectSyncEnabled !== enrolledClient.projectSyncEnabled)
      throw Error('Could not confirm client-only enrollment with Remote Control off.');
    if (!connectionId) return {...state, setup: {complete: true, scope: 'client', endToEndAcceptance: 'not-checked'}};
  }
  const permissions = state.permissions?.permissions || state.permissions;
  if (anywhereAccess && permissions?.supported && (permissions.screenRecording !== 'granted' || permissions.accessibility !== 'granted'))
    throw Error('Screen Recording or Accessibility permission is missing. Grant it in System Settings and rerun aglit init.');
  if (anywhereAccess && (!state.email || state.enabled !== true || state.connected !== true || !state.deviceId))
    throw Error('Remote Control is not connected. Complete sign-in and use aglit access enable, then rerun aglit init.');
  const selection = deferModelCheck ? null : (await listModelConnections(control, localOnly)).selection;
  const modelDeferred = !selection || allowUnavailableDiscovery && selection.status === 'discovery-unavailable';
  if (!modelDeferred && (selection.status !== 'selected' || !selection.connection_id ||
      connectionId && selection.connection_id !== connectionId))
    throw Error('The saved model connection is not ready. Run aglit models list, reconnect the selected account, then rerun aglit init.');
  return {...state, setup: {complete: true, scope: enrolledClient ? 'client' : anywhereAccess ? 'anywhere-access' : 'local',
    ...(modelDeferred ? {modelStatus: 'deferred', modelConnectionId: connectionId ?? null} : {modelConnectionId: selection.connection_id}),
    endToEndAcceptance: 'not-checked'}};
}

function pendingAnywhereAccess(state, requiresLocalApproval) {
  return { ...state, requiresLocalApproval, setup: { complete: false, scope: 'anywhere-access',
    anywhereAccessStatus: 'pending',
    nextAction: requiresLocalApproval ? 'approve-anywhere-access-locally' : 'check-anywhere-access-status' } };
}

async function completeAnywhereAccess(control, ui, state, {interactive, delay = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  if (!state.email) throw Error('Sign in to Aglit before setting up Remote Control.');
  const ownerEmail = state.email;
  let deviceId = state.deviceId;
  const enabling = state.enabled !== true;
  const checkIdentity = current => {
    if (current.email !== ownerEmail || deviceId && current.deviceId !== deviceId)
      throw Object.assign(Error('The setup account or device changed. Existing access was preserved; rerun aglit init.'), { setupIdentityChanged: true });
    deviceId ||= current.deviceId;
  };
  if (enabling) {
    if (state.nativeAccessApprovalVersion !== 1)
      throw Error('Update Aglit Desktop before enabling Remote Control from the terminal.');
    ui.info('Remote Control lets you use this computer from the Console and your phone. Only you and the teammates you invite can control it, and remote session traffic is end-to-end encrypted.');
    // Matches the 180-second timeoutMs for this window in computer-account-control.ts.
    ui.info('A window titled “Enable Remote Control on this computer?” is now open on this computer\'s own desktop.');
    ui.info('On a virtual machine it shows on the VM\'s own screen, not in this terminal. It waits 3 minutes; choose “Enable”.');
    if (process.platform === 'darwin')
      ui.info('If Touch ID approval is turned on, macOS then asks for Touch ID or your password and waits about 20 seconds.');
    try {
      state = await ui.step('Request local Remote Control approval', () => control('enable', { requireTwoFactor: 'true' }));
    } catch (error) {
      if (/Native command timed out/.test(error?.message || ''))
        throw Error('Timed out waiting for the “Enable Remote Control on this computer?” window on this computer\'s own desktop. ' +
          'On a virtual machine it opens on the VM\'s own screen. Open that screen, run aglit init again and choose “Enable”.');
      throw error;
    }
    checkIdentity(state);
    if (state.enabled !== true) {
      ui.info('Remote Control is still off. Run aglit access enable to request local approval again.');
      return pendingAnywhereAccess(state, true);
    }
  }
  return ui.step('Check Remote Control readiness', async () => {
    // A first registration on a cold or busy computer can take over a minute.
    const deadline = Date.now() + (enabling ? 180_000 : 15_000);
    const readStatus = async () => {
      const remaining = Math.max(1, Math.min(30000, deadline - Date.now()));
      const current = await control('status', {}, undefined, remaining);
      checkIdentity(current);
      return current;
    };
    let latest = state;
    while (Date.now() < deadline) {
      let current;
      try { current = latest = await readStatus(); }
      catch (error) {
        if (error?.cancelled || error?.setupIdentityChanged || error?.boundedStatusReadTimeout !== true) throw error;
        // Keep only the last verified identity; incomplete setup cannot expose remote discovery.
        break;
      }
      // Pool discovery uses native Anywhere Access readiness. Each connection keeps
      // its own authority; private-peer pairing is not a universal pool prerequisite.
      if (current.enabled === true && current.connected === true && current.deviceId) {
        if (interactive && current.requireTwoFactor !== false)
          await require('./access-codes.cjs').showAccessCodes(control, ui);
        return current;
      }
      await delay(Math.max(0, Math.min(1500, deadline - Date.now())));
    }
    ui.info(latest.enabled === true
      ? 'Remote Control is connecting. Run aglit access status to check the device connection.'
      : 'Remote Control is off. Run aglit access enable to request local approval.');
    return pendingAnywhereAccess(latest, latest.enabled !== true);
  });
}
module.exports = {verifySetup, isEnrolledClient, completeAnywhereAccess};
