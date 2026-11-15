'use strict';
const fs = require('node:fs'), path = require('node:path');
const {execFileSync} = require('node:child_process');
// This source-only launcher owns the explicit Dev environment boundary.
const screenControlIdentity = require('../../packages/desktop-app/shared/screen-control-identity.cjs').descriptor('dev');

// Select only an explicitly configured helper or this source generation's own
// signed output. Never search other applications, users or disposable cohorts.
function inspectScreenCaptureHelper(helper) {
  // The stable named bundle and the normal producer's fixed output both carry
  // the same sealed Dev identity. Folder spelling alone never admits a helper.
  const suffixes = [screenControlIdentity.productName + '.app', 'screen-capture-helper.app']
    .map(name => path.join(name, 'Contents', 'MacOS', 'screen-capture-helper'));
  if (!path.isAbsolute(helper) || !suffixes.some(suffix => helper.endsWith(path.sep + suffix)) || fs.realpathSync(helper) !== helper || !fs.statSync(helper).isFile())
    throw Error('A canonical signed screen-capture helper is required');
  const bundle = path.resolve(helper, '../../..');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R',
    '=identifier "' + screenControlIdentity.appId + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"', bundle],
    {stdio: 'pipe', timeout: 15000});
  const info = path.join(bundle, 'Contents', 'Info.plist');
  const value = key => execFileSync('/usr/bin/plutil', ['-extract',key,'raw','-o','-',info], {encoding:'utf8',timeout:5000}).trim();
  if (value('CFBundleIdentifier') !== screenControlIdentity.appId ||
      value('CFBundleName') !== screenControlIdentity.productName ||
      value('CFBundleDisplayName') !== screenControlIdentity.productName ||
      value('AglitScreenControlEnvironment') !== screenControlIdentity.environment ||
      value('CFBundleExecutable') !== 'screen-capture-helper')
    throw Error('The configured helper does not match the signed Dev Screen Control identity');
  if (!fs.readFileSync(helper).includes(Buffer.from('--authenticate-owner')))
    throw Error('The screen-capture helper does not support OS owner authentication');
  return helper;
}
function prepareNativeHelpers({env, sourceRoot, dist}) {
  if (process.platform === 'darwin') {
    const suffix = 'desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper';
    const explicit = env.AGLIT_SCK_HELPER_PATH;
    const candidates = explicit ? [explicit] : [...new Set([
      path.join(dist, suffix), path.join(sourceRoot, 'packages/desktop-app/dist-electron', suffix)
    ])];
    let selected;
    for (const candidate of candidates) {
      try { selected = inspectScreenCaptureHelper(candidate); break; }
      catch { if (explicit) break; }
    }
    if (!selected) throw Error('No compatible signed OS-authentication helper is configured. Set screenCapture in this profile\'s private native-helpers.json to a reviewed current helper, then retry.');
    env.AGLIT_SCK_HELPER_PATH = selected;
  }
  if (env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE)
    require('../../packages/desktop-app/scripts/utils/codex-computer-use-bundle.cjs').inspect(env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE, {signatureTimeoutMs:120000});
  return env;
}
module.exports = {prepareNativeHelpers, inspectScreenCaptureHelper};
