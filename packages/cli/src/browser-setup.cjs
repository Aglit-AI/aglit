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
  // Keep the existing init entrypoint, but require confirmed browser readiness.
  // A failed setup must not be followed by a successful init result.
  return setupBrowser(control, ui, interactive, options);
}
module.exports = {setupBrowser, setupOptionalBrowser};
