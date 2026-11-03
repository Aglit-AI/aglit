'use strict';
// Revoke this installation before removing its active account. Failed cloud
// revocation keeps authentication available for the same explicit retry.
async function signOutComputerUse(deps) {
  const deviceId = await deps.registeredDevice();
  await deps.disable();
  if (!await deps.isDisabled()) throw Error('Anywhere Access has not stopped; account preserved');
  if (deviceId) await deps.revoke(deviceId);
  await deps.logout();
  await deps.forgetRegistration();
}
module.exports = { signOutComputerUse };
