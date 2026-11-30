'use strict';
// Revoke this installation before removing its active account. Failed cloud
// revocation keeps authentication available for the same explicit retry.
// A session the server already rejects (401) can never revoke anything, so
// that case signs out locally and leaves the registration for another device.
async function signOutComputerUse(deps) {
  const deviceId = await deps.registeredDevice();
  await deps.disable();
  if (!await deps.isDisabled()) throw Error('Anywhere Access has not stopped; account preserved');
  let cloudRevocation = deviceId ? 'confirmed' : 'not-registered';
  if (deviceId) {
    try { await deps.revoke(deviceId); }
    catch (error) {
      if (!/\(401\)/.test(String(error && error.message))) throw error;
      cloudRevocation = 'session-rejected';
    }
  }
  await deps.logout();
  await deps.forgetRegistration();
  return { cloudRevocation };
}
module.exports = { signOutComputerUse };
