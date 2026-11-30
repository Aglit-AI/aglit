'use strict';
// Clears this computer's local account state without asking the account server,
// for a computer left looking signed in after the server rejected its session.
// It stops Anywhere Access, signs out locally, forgets the team registration and
// returns to the default account server. Device keys stay trusted, so the
// computer reconnects after the next sign-in.
async function resetComputerAccount(deps) {
  const disabled = await deps.disable();
  if (!await deps.isDisabled()) throw Error('Anywhere Access has not stopped; account state preserved');
  await deps.deactivateSessions();
  await deps.forgetRegistration();
  await deps.resetAccountServer();
  return { reset: true, cloudRevocation: (disabled && disabled.cloudRevocation) || 'not-registered' };
}
module.exports = { resetComputerAccount };
