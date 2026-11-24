'use strict';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const profilePermissionRequired = browser => browser.permissionRequired === 'chrome-profile-access';
async function setupBrowser(control, ui, interactive, options = {}) {
  if (process.platform === 'darwin') {
    const screen = await ui.step('Set up Computer Use before browser control', () =>
      require('./screen-control.cjs').screenControlCommand(control, interactive ? 'setup' : 'status', options));
    if (!screen.ready) throw Error(screen.nextAction || 'Complete aglit desktop setup before browser setup.');
  }
  async function ensureProfileAccess(browser) {
    if (!profilePermissionRequired(browser)) return browser;
    ui.info('macOS blocked access to Chrome profile data. In System Settings → Privacy & Security → Files & Folders, enable Google Chrome for the Aglit app or helper named by macOS. This allows access to Chrome profile data, which may include sensitive browsing and sign-in data.');
    if (!interactive)
      throw Object.assign(Error('BROWSER_PROFILE_ACCESS_DENIED: Chrome profile access is required. A person must open System Settings → Privacy & Security → Files & Folders, allow Google Chrome for the named Aglit app/helper, then rerun aglit browser setup.'), {code:'BROWSER_PROFILE_ACCESS_DENIED'});
    const owner = await control('status');
    const assertOriginalOwner = async () => {
      const current = await control('status');
      if (current.running !== true || current.pid !== owner.pid || current.deviceId !== owner.deviceId || current.email !== owner.email)
        throw Error('The original runtime, account or device changed during browser permission setup. Verify its owner, then rerun aglit browser setup.');
    };
    if (!await ui.browserPermission())
      throw Error('Browser setup paused. Rerun aglit browser setup when you are ready to allow Chrome profile access.');
    await assertOriginalOwner();
    await control('permissions', {permission:'chrome-profile-access'});
    return ui.step('Waiting for Chrome profile access', async () => {
      const deadline = Date.now() + 180000;
      do {
        const current = await control('browser-status');
        if (!profilePermissionRequired(current)) { await assertOriginalOwner(); return current; }
        await delay(1500);
      } while (Date.now() < deadline);
      throw Error('Chrome profile access is still blocked. Leave the Files & Folders pane open, allow the named app/helper, then rerun aglit browser setup.');
    });
  }
  let browser = await ui.step('Check Aglit AI browser extension', () => control('browser-status'));
  browser = await ensureProfileAccess(browser);
  if (browser.installed && browser.enabled && browser.connected === true) return browser;
  if (browser.enabled) {
    ui.info('The Aglit extension is enabled but its native browser connection is not confirmed. Open the extension in its original Chrome profile.');
  } else {
    let prepared;
    try {
      prepared = await ui.step('Set up Aglit AI browser extension', () => control('browser-setup'));
    } catch (error) {
      // First setup may prepare the extension before Chrome profile inspection
      // can detect a denied permission. Retry only after that exact denial clears.
      const blocked = await control('browser-status');
      if (!profilePermissionRequired(blocked)) throw error;
      await ensureProfileAccess(blocked);
      prepared = await ui.step('Continue Aglit AI browser extension setup', () => control('browser-setup'));
    }
    ui.browserExtension(prepared);
  }
  if (!interactive) {
    browser = await ensureProfileAccess(await control('browser-status'));
    if (browser.installed && browser.enabled && browser.connected === true) return browser;
    throw Error('Browser setup is incomplete: the Aglit AI extension must be installed, enabled, and connected in its original Chrome profile. Run aglit browser setup to resume.');
  }
  return ui.step('Waiting for Chrome extension connection', async () => {
    const deadline = Date.now() + 180000;
    do {
      browser = await ensureProfileAccess(await control('browser-status'));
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
