'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');

// signAndEditExecutable=false also disables icon updates.
// Edit the icon explicitly without enabling certificate discovery or signing.
async function brandUnsignedWindowsApp(context, packageRequire) {
  if (context.electronPlatformName !== 'win32' ||
      context.packager.platformSpecificBuildOptions.signAndEditExecutable !== false) return;
  const { appInfo } = context.packager;
  if (appInfo.productName !== 'Aglit Mini Computer' || appInfo.productFilename !== 'Aglit AI') {
    throw new Error('Expected Aglit product and executable required');
  }
  const builderRequire = createRequire(packageRequire.resolve('app-builder-lib'));
  const { executeAppBuilder } = builderRequire('builder-util');
  await executeAppBuilder(['rcedit', '--args', JSON.stringify([
    path.join(context.appOutDir, 'Aglit AI.exe'),
    '--set-version-string', 'ProductName', 'Aglit Mini Computer',
    '--set-version-string', 'FileDescription', 'Aglit Mini Computer',
    '--set-icon', path.resolve(__dirname, '../../assets/icons/icon.ico'),
  ])]);
}
module.exports = { brandUnsignedWindowsApp };
