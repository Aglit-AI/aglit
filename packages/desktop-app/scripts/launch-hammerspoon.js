#!/usr/bin/env node

/**
 * Launch Hammerspoon in the background so its CLI can respond immediately.
 */

const { exec } = require('child_process');

function launchHammerspoon(logPrefix = '[HammerspoonLauncher]') {
  return new Promise(resolve => {
    if (process.platform !== 'darwin') {
      return resolve(false);
    }

    exec('open -g -a Hammerspoon', { timeout: 5000 }, error => {
      if (error) {
        console.warn(
          `${logPrefix} Failed to launch Hammerspoon:`,
          error instanceof Error ? error.message : error
        );
        resolve(false);
      } else {
        console.log(`${logPrefix} Hammerspoon launched`);
        resolve(true);
      }
    });
  });
}

module.exports = { launchHammerspoon };

if (require.main === module) {
  launchHammerspoon().then(success => process.exit(success ? 0 : 1));
}
