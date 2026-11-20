'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');

// signAndEditExecutable=false also disables icon updates.
// Edit the icon explicitly without enabling certificate discovery or signing.
async function brandUnsignedWindowsApp(context, packageRequire) {
  if (context.electronPlatformName !== 'win32' ||
      context.packager.platformSpecificBuildOptions.signAndEditExecutable !== false) return;
  const { appInfo } = context.packager;
  const scoped=context.packager.config.extraMetadata?.aglitDesktopEnvironment;
  const identity=scoped?require('../../packages/desktop-app/shared/desktop-environment.cjs').validate(scoped):null;
  const expectedFilename=identity?.productName||'Aglit AI';
  if (!(identity?appInfo.productName===identity.productName:['Aglit Mini Computer', 'Aglit Computer Use'].includes(appInfo.productName)) || appInfo.productFilename !== expectedFilename) {
    throw new Error('Expected Aglit product and executable required');
  }
  const electronBuilderRequire = createRequire(packageRequire.resolve('electron-builder'));
  const builderRequire = createRequire(electronBuilderRequire.resolve('app-builder-lib'));
  // The pinned builder edits PE resources through resedit; builder-util no longer
  // exports executeAppBuilder. Use that same editor without invoking signing.
  const { editWindowsResources } = builderRequire('./util/resEdit');
  await editWindowsResources({
    file: path.join(context.appOutDir, expectedFilename+'.exe'),
    versionStrings: {
      ProductName: appInfo.productName,
      FileDescription: appInfo.productName,
    },
    fileVersion: appInfo.buildVersion,
    productVersion: appInfo.version,
    iconPath: path.resolve(__dirname, '../../assets/icons', identity ? `icon-${identity.environment}.ico` : 'icon.ico'),
  });
}
module.exports = { brandUnsignedWindowsApp };
