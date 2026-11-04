'use strict';
async function setupAccount(control, ui, state, { interactive, expectedEmail, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (state.email && interactive) {
    const choice = await ui.account(state.email);
    if (choice === 'change') {
      try { await control('account-sign-out'); }
      catch (error) { if (/Unknown Computer Use command/.test(error.message)) throw Error('Update the Aglit runtime before switching accounts. The current account is unchanged.'); throw error; }
      state = await control('status');
      if (state.email) throw Error('The previous account has not signed out. Setup stopped.');
    }
  }
  if (!state.email) {
    state = await ui.step('Sign in to Aglit in your browser', async () => {
      await control('login'); const deadline = Date.now() + 5 * 60000;
      while (Date.now() < deadline) { await delay(1500); const current = await control('status'); if (current.email) return current; }
      throw Error('Sign-in timed out. Run aglit init to resume.');
    });
    ui.selection('Aglit account', state.email);
  }
  if (expectedEmail && state.email.toLowerCase() !== expectedEmail.toLowerCase())
    throw Error(`Signed in as ${state.email}; expected ${expectedEmail}. Rerun aglit init and choose a different account.`);
  return state;
}
module.exports = { setupAccount };
