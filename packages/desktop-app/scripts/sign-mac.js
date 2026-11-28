'use strict';
const path = require('node:path');
const builderRoot = path.dirname(require.resolve('electron-builder'));
const signingRoot = path.dirname(require.resolve('app-builder-lib', { paths: [builderRoot] }));
const { signAsync } = require(require.resolve('@electron/osx-sign', { paths: [signingRoot] }));

module.exports = async function signMac(options) {
  // Remove Swift debugger paths before signatures and signed-input custody.
  // Keep release privacy inspection unchanged; never touch vendor helpers.
  if (options.platform === 'darwin') {
    const fs = require('node:fs');
    const { execFileSync } = require('node:child_process');
    for (const name of ['sdk-xpc-client', 'aglit-sdk-extension', 'camera-capture-helper']) {
      const file = path.join(options.app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin', name);
      if (!fs.existsSync(file)) continue;
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) {
        throw new Error('Owned native helper required for release debug cleanup');
      }
      execFileSync('/usr/bin/strip', ['-S', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
  }
  // Developer ID builds do not require automatic provisioning-profile discovery.
  // That scan stats unrelated cwd entries, including optional runtime links.
  // Explicit profiles and Mac App Store signing retain the signer's normal path.
  const vmOptions = require('./utils/desktop-mac-vm-signing.cjs').withSigningOptions(options);
  const signedInputs=require('./utils/native-signed-input-slots.cjs').prepareSignedInputSlots(vmOptions,path.join(path.dirname(require.resolve('@electron/osx-sign',{paths:[signingRoot]})),'sign.js'));
  try {
  await require('../../../scripts/deploy/release-timings.cjs').measure('app-sign',()=>signAsync({
    ...require('./utils/mac-signing-data-resources.cjs').withDataResourceIgnore(signedInputs.options),
    ...(options.platform === 'darwin' && !options.provisioningProfile
      ? { preEmbedProvisioningProfile: false } : {}),
  }));
  signedInputs.verify();
  } finally { signedInputs.close?.(); }
};
