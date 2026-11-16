'use strict';
async function signOut(control) {
  try { await control('account-sign-out'); }
  catch (error) {
    if (/Unknown Computer Use command/.test(error.message))
      throw Error('Update the Aglit runtime before switching accounts. The current account is unchanged.');
    throw error;
  }
  const state = await control('status');
  if (state.email) throw Error('The previous account has not signed out. Setup stopped.');
  return state;
}

async function selectSetupAccountServer(control, ui, state, { interactive, origin, providerId }) {
  if (!interactive && origin === undefined && providerId === undefined)
    return { state };
  const current = await control('account-server', { operation: 'get' }).catch(error => {
    if (origin !== undefined || providerId !== undefined || !/Unknown Computer Use command/.test(error.message)) throw error;
    return null;
  });
  if (!current) return { state };
  let next = origin;
  if (interactive && next === undefined) {
    const choice = await ui.accountServer(current);
    if (choice === 'custom') next = await ui.accountServerOrigin();
    if (choice === 'default') next = 'default';
  }
  let accountServer = current;
  if (next !== undefined) {
    const useDefault = next.trim() === 'default';
    const serverUrl = useDefault ? '' : next.trim();
    const sameSelection = useDefault ? !current.custom : [current.origin, current.origin + '/'].includes(serverUrl);
    if (!sameSelection) {
      if (useDefault && providerId !== undefined) throw Error('--auth-provider requires a company account server.');
      if (state.email || current.user?.email) {
        if (!interactive) throw Error('Run aglit init interactively to change the server while signed in.');
        // Verify the endpoint before changing the current account or registration.
        if (!useDefault) await ui.step('Verify the account server', () =>
          control('account-server', { operation: 'inspect', server_url: serverUrl }));
        if (!await ui.confirmAccountServerChange()) throw Object.assign(Error('Setup cancelled'), { cancelled: true });
        state = await signOut(control);
      }
      accountServer = await ui.step('Save the account server', () =>
        control('account-server', { operation: 'set', server_url: serverUrl }));
      ui.selection('Account server', accountServer.origin);
    }
  }
  if (providerId !== undefined && !accountServer.custom)
    throw Error('--auth-provider requires a company account server.');
  return { state, accountServer };
}

async function setupAccount(control, ui, state, {
  interactive, expectedEmail, accountServer, providerId,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  let loginRequested = Boolean(expectedEmail || providerId);
  if (state.email && interactive) {
    const choice = await ui.account(state.email);
    if (choice === 'change') {
      loginRequested = true;
      state = await signOut(control);
    }
  }
  if (!state.email && !loginRequested && (!interactive || await ui.account() !== 'login')) return state;
  if (!state.email) {
    if (!providerId && interactive && accountServer?.custom) {
      const { providers } = await ui.step('Find company sign-in options', () =>
        control('account-server', { operation: 'inspect', server_url: accountServer.origin }));
      if (providers.length > 1) providerId = await ui.accountProvider(providers);
    }
    state = await ui.step('Sign in to Aglit in your browser', async () => {
      await control('login', providerId ? { provider_id: providerId } : {});
      const deadline = Date.now() + 5 * 60000;
      while (Date.now() < deadline) { await delay(1500); const current = await control('status'); if (current.email) return current; }
      throw Error('Sign-in timed out. Run aglit init to resume.');
    });
    ui.selection('Aglit account', state.email);
  }
  if (expectedEmail && state.email.toLowerCase() !== expectedEmail.toLowerCase())
    throw Error(`Signed in as ${state.email}; expected ${expectedEmail}. Rerun aglit init and choose a different account.`);
  return state;
}
module.exports = { selectSetupAccountServer, setupAccount };
