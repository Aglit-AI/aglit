'use strict';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function setupBrowser(control, ui, interactive) {
  let browser = await ui.step('Check Aglit AI browser extension', () => control('browser-status'));
  if (browser.installed && browser.enabled && browser.connected === true) return browser;
  if (browser.enabled) {
    ui.info('The Aglit extension is enabled but its native browser connection is not confirmed. Open the extension in its original Chrome profile.');
  } else {
    const prepared = await ui.step('Set up Aglit AI browser extension', () => control('browser-setup'));
    ui.browserExtension(prepared);
  }
  if (!interactive) return control('browser-status');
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
async function setupOptionalBrowser(control, ui, interactive) {
  try { return await setupBrowser(control, ui, interactive); }
  catch (error) {
    if (error.cancelled) throw error;
    ui.info('Browser setup is incomplete: ' + error.message + '\nRetry with aglit browser setup.');
    return { installed: false, enabled: false, detectionAvailable: false, setupRequired: true };
  }
}
module.exports = {setupBrowser, setupOptionalBrowser};
