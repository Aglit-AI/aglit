'use strict';
const path = require('node:path');
const builderRoot = path.dirname(require.resolve('electron-builder'));
const signingRoot = path.dirname(require.resolve('app-builder-lib', { paths: [builderRoot] }));
const { signAsync } = require(require.resolve('@electron/osx-sign', { paths: [signingRoot] }));

module.exports = async function signMac(options) {
  // Developer ID builds do not require automatic provisioning-profile discovery.
  // That scan stats unrelated cwd entries, including optional runtime links.
  // Explicit profiles and Mac App Store signing retain the signer's normal path.
  const signedInputs=require('./utils/native-signed-input-slots.cjs').prepareSignedInputSlots(options,path.join(path.dirname(require.resolve('@electron/osx-sign',{paths:[signingRoot]})),'sign.js'));
  try {
  await require('../../../scripts/deploy/release-timings.cjs').measure('app-sign',()=>signAsync({
    ...require('./utils/mac-signing-data-resources.cjs').withDataResourceIgnore(signedInputs.options),
    ...(options.platform === 'darwin' && !options.provisioningProfile
      ? { preEmbedProvisioningProfile: false } : {}),
  }));
  signedInputs.verify();
  } finally { signedInputs.close?.(); }
};
