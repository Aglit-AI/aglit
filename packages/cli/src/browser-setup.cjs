'use strict';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const legacyProfileDenial = browser => browser.permissionRequired === 'chrome-profile-access' || browser.errorCode === 'BROWSER_PROFILE_ACCESS_DENIED';
async function setupBrowser(control, ui, interactive, options = {}) {
  if (process.platform === 'darwin') {
    const screen = await ui.step('Set up Computer Use before browser control', () =>
      require('./screen-control.cjs').screenControlCommand(control, interactive ? 'setup' : 'status', options));
    if (!screen.ready) throw Error(screen.nextAction || 'Complete aglit desktop setup before browser setup.');
  }
  let browser = await ui.step('Check Aglit AI browser extension', () => control('browser-status'));
  if (browser.installed && browser.enabled && browser.connected === true) return browser;
  if (legacyProfileDenial(browser))
    throw Error('Open the enabled Aglit AI extension in its original Chrome profile. If it still cannot connect, update Aglit Desktop and rerun aglit browser setup.');
  if (browser.enabled) {
    ui.info('The Aglit extension is enabled but its native browser connection is not confirmed. Open the extension in its original Chrome profile.');
  } else {
    const prepared = await ui.step('Set up Aglit AI browser extension', () => control('browser-setup'));
    ui.browserExtension(prepared);
  }
  if (!interactive) {
    browser = await control('browser-status');
    if (browser.installed && browser.enabled && browser.connected === true) return browser;
    throw Error('Browser setup is incomplete: the Aglit AI extension must be installed, enabled, and connected in its original Chrome profile. Run aglit browser setup to resume.');
  }
  return ui.step('Waiting for Chrome extension connection', async () => {
    const deadline = Date.now() + 180000;
    do {
      browser = await control('browser-status');
      if (browser.installed && browser.enabled && browser.connected === true) return browser;
      await delay(1500);
    } while (Date.now() < deadline);
    throw Error('Open the enabled Aglit AI extension in its original Chrome profile, then run aglit browser setup.');
  });
}
async function setupOptionalBrowser(control, ui, interactive, options) {
  // Browser control is one capability. Without it the computer is still set up,
  // so init reports it as not connected and goes on to the Console.
  try { return await setupBrowser(control, ui, interactive, options); }
  catch (error) {
    if (error?.cancelled) throw error;
    const command = options?.environment && options.environment !== 'production' ? `aglit-${options.environment}` : 'aglit';
    ui.info(`Browser control is not set up yet: ${error.message} Setup continues; run ${command} browser setup when Chrome is ready.`);
    return {connected: false, error: error.message, nextAction: `${command} browser setup`};
  }
}
async function openConsole(control, environment, {employee, device} = {}) {
  const targeted = employee !== undefined || device !== undefined;
  const requested = process.env.AGLIT_CONSOLE_BROWSER;
  if (requested !== undefined && !['automation', 'default'].includes(requested))
    throw Error('AGLIT_CONSOLE_BROWSER must be automation or default.');
  const browser = requested ?? (process.env.AGLIT_SESSION_ID ? 'automation' : undefined);
  const open = withBrowser => control(targeted ? 'open-console' : 'open-web', {
    environment,
    ...(employee ? {employee_id: employee} : {}),
    ...(device ? {device_id: device} : {}),
    ...(withBrowser && browser ? {browser} : {}),
  });
  return open(true).catch(error => {
    if (browser && /Unknown Computer Use command or field/.test(error.message)) return open(false);
    throw error;
  }).catch(error => {
    if (targeted && /Unknown Computer Use command/.test(error.message))
      throw Error('Update Aglit Desktop before opening a specific employee or device from the CLI.');
    throw error;
  });
}

async function showSetupNextSteps(control, ui, {interactive, connected, environment, clientOnly = false, openBrowser = true}) {
  if (!interactive) return;
  const command = environment === 'production' ? 'aglit' : `aglit-${environment}`;
  if (!connected && !clientOnly) {
    ui.info(`To use this computer from the Console or a phone, run ${command} init and sign in.`);
    return;
  }
  if (openBrowser) {
    try {
      const result = await openConsole(control, environment);
      ui.info(clientOnly ? 'Choose another computer in the Console. Sign in and verify the target if prompted.' : result.signed_in === true ? 'Aglit Console is open and signed in with this computer.' :
        'Check the opened Console tab to finish device verification.');
    } catch {
      ui.info(`Setup is saved. To open the Console, run ${command} console.`);
    }
  }
  if (clientOnly) return;
  ui.info('On your phone, sign in to Aglit AI with the same account. Choose this computer, open a chat and tap Open desktop.');
  ui.info('iPhone and iPad: https://apps.apple.com/app/id6754395814');
  ui.info('Android: https://play.google.com/store/apps/details?id=ai.aglit.mobile');
  ui.info('Aglit is open core. If you find it useful, a star helps others find it: https://github.com/Aglit-AI/aglit');
}

module.exports = {setupBrowser, setupOptionalBrowser, openConsole, showSetupNextSteps};
