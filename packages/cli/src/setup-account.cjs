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

// Aglit's own sign-in providers, completed by this computer's runtime.
const AGLIT_PROVIDERS = ['google', 'apple', 'microsoft', 'email'];

async function selectSetupAccountServer(control, ui, state, { interactive, origin, providerId, offerSetupMode }) {
  if (!interactive && origin === undefined && providerId === undefined)
    return { state };
  const current = await control('account-server', { operation: 'get' }).catch(error => {
    if (origin !== undefined || providerId !== undefined || !/Unknown Computer Use command/.test(error.message)) throw error;
    return null;
  });
  if (!current) return { state };
  let next = origin;
  if (interactive && next === undefined) {
    const firstSetup = offerSetupMode && !providerId && !state.email && !current.user?.email && !current.custom;
    const choice = firstSetup ? await ui.setupMode(current) : await ui.accountServer(current);
    if (choice === 'login')
      return { state, accountServer: current, accountChoice: choice };
    if (choice === 'custom') next = await ui.accountServerOrigin();
    if (choice === 'default') next = 'default';
  }
  let accountServer = current;
  if (next !== undefined) {
    const useDefault = next.trim() === 'default';
    const serverUrl = useDefault ? '' : next.trim();
    const sameSelection = useDefault ? !current.custom : [current.origin, current.origin + '/'].includes(serverUrl);
    if (!sameSelection) {
      if (useDefault && providerId !== undefined && !AGLIT_PROVIDERS.includes(providerId))
        throw Error('--auth-provider names a company provider; use google, apple, microsoft or email with the Aglit server.');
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
  if (providerId !== undefined && !accountServer.custom && !AGLIT_PROVIDERS.includes(providerId))
    throw Error('--auth-provider names a company provider; use google, apple, microsoft or email with the Aglit server.');
  return { state, accountServer };
}

async function setupAccount(control, ui, state, {
  interactive, expectedEmail, accountServer, providerId, accountChoice,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  let loginRequested = Boolean(expectedEmail || providerId);
  // Signing in again as the same account (for example after the server rejected an
  // expired session) replaces only the session. It never signs out, so this
  // computer's pairings and other computers' trust in it are kept.
  let refresh = null;
  if (state.email && interactive && (!expectedEmail || state.email.toLowerCase() !== expectedEmail.toLowerCase())) {
    const choice = await ui.account(state.email);
    if (choice === 'change') {
      loginRequested = true;
      state = await signOut(control);
    } else if (choice === 'refresh') {
      if (!state.accountSession) throw Error('Update the Aglit runtime to sign in again without signing out.');
      refresh = { email: state.email, session: state.accountSession };
      loginRequested = true;
      expectedEmail = state.email;
      state = { ...state, email: null };
    }
  }
  const signedIn = current => current.email && (!refresh || current.accountSession && current.accountSession !== refresh.session);
  // Guided setup always signs in; there is no local-only choice. Unattended
  // setup without an account still returns as it is for the caller to report.
  if (!state.email && !loginRequested && !interactive) return state;
  if (!state.email) {
    if (interactive && !refresh && !accountServer?.custom) ui.termsNotice();
    if (!providerId && interactive && accountServer?.custom) {
      const { providers } = await ui.step('Find company sign-in options', () =>
        control('account-server', { operation: 'inspect', server_url: accountServer.origin }));
      if (providers.length > 1) providerId = await ui.accountProvider(providers);
    }
    if (!providerId && interactive && !accountServer?.custom) providerId = await ui.aglitProvider();
    if (providerId === 'email') {
      if (!interactive) throw Error('Run aglit init with email sign-in in an interactive terminal so you can enter the one-time code privately.');
      // The code goes from the person to this computer's runtime; it is never stored.
      const email = expectedEmail ?? await ui.signInEmail();
      await ui.step('Send a sign-in code', () => control('login', { provider_id: 'email', email }));
      // A mistyped code is retried here; only a third failure ends setup.
      for (let attempt = 1; !state?.email; attempt++) {
        const code = await ui.signInCode(email);
        // The runtime asks for the age and terms confirmation in its own window and waits two minutes for it.
        if (!accountServer?.custom) ui.info("Now click “Agree and continue” in the Aglit sign-in window on this computer's desktop within 2 minutes. Using SSH or a virtual machine? Open that computer's own screen.");
        try {
          state = await ui.step('Sign in to Aglit', () => control('login', { provider_id: 'email', email, code }));
          if (state?.email && !signedIn(state)) state = { ...state, email: null };
        }
        catch (error) {
          if (error.name === 'TimeoutError' || error.message === 'Sign-in cancelled.' ||
              error.message === 'Sign-in timed out. Run aglit init to resume.') throw error;
          const reason = String(error.message).replace(/\.$/, '');
          if (attempt >= 3 || !interactive) throw Error(`${reason}. Run aglit init to get a new code.`);
          ui.info(`${reason}. Check the code and try again.`);
        }
      }
      ui.selection('Aglit account', state.email);
    }
  }
  if (!state.email) {
    state = await ui.step('Sign in to Aglit in your browser', async () => {
      if (interactive && !accountServer?.custom) ui.info('Review the sign-in prompt on this computer’s desktop before continuing in the browser.');
      const opened = await control('login', providerId ? { provider_id: providerId } : {});
      // A way forward when no browser window appears (for a VM, look at its own desktop).
      if (opened?.userCode) ui.info(`Enter this code on the sign-in page: ${opened.userCode}`);
      if (opened?.url) ui.info(opened.opened === false
        ? `Open this link in a browser on this computer to sign in: ${opened.url}`
        : `A sign-in page opened in this computer's browser. If you don't see it, open: ${opened.url}`);
      const deadline = Date.now() + 5 * 60000;
      while (Date.now() < deadline) { await delay(1500); const current = await control('status'); if (signedIn(current)) return current; }
      throw Error('Sign-in timed out. Run aglit init to resume.');
    });
    ui.selection('Aglit account', state.email);
  }
  if (expectedEmail && state.email.toLowerCase() !== expectedEmail.toLowerCase())
    throw Error(`Signed in as ${state.email}; expected ${expectedEmail}. Rerun aglit init and choose a different account.`);
  return state;
}
module.exports = { selectSetupAccountServer, setupAccount };
