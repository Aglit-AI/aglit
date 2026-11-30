'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const identifier = 'ai.aglit.desktop.vm-engine';
const virtualization = 'com.apple.security.virtualization';
const enginePath = bundle => path.join(bundle, 'Contents/Resources/store-vm-engine');

function withSigningOptions(options) {
  if (!process.env.AGLIT_DESKTOP_MAC_VM_RUNTIME_BUILD) return options;
  const helper = enginePath(options.app);
  if (options.platform !== 'darwin' || options.type !== 'distribution' || !fs.lstatSync(helper).isFile())
    throw Error('Original Developer ID Desktop VM signing target required');
  return {
    ...options,
    optionsForFile(file) {
      const prior = options.optionsForFile?.(file);
      if (file !== helper) return prior;
      return {
        ...prior,
        entitlements: path.resolve(__dirname, '../../resources/entitlements.desktop-vm.plist'),
        additionalArguments: [...(prior?.additionalArguments || []), '--identifier', identifier],
      };
    },
  };
}

function verify(bundle, appIdentifier = 'ai.aglit.desktop') {
  if (!['ai.aglit.desktop', 'ai.aglit.desktop.staging'].includes(appIdentifier))
    throw Error('Canonical Desktop VM app identifier required');
  const options = { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] };
  const command = args => execFileSync('/usr/bin/codesign', args, options);
  const developer = 'anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
  const helper = enginePath(bundle);
  command(['--verify', '--deep', '--strict', '-R', `=${developer} and identifier "${appIdentifier}"`, bundle]);
  command(['--verify', '--strict', '-R', `=${developer} and identifier "${identifier}" and entitlement["${virtualization}"] exists`, helper]);
  const signed = command(['--display', '--entitlements', ':-', helper]);
  const entitlement = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: signed, encoding: 'utf8', timeout: 5000 }));
  if (Object.keys(entitlement).length !== 1 || entitlement[virtualization] !== true)
    throw Error('Desktop VM helper has unexpected entitlements');
}

module.exports = { withSigningOptions, verify };
