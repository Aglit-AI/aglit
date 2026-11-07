'use strict';
const fs = require('node:fs'), path = require('node:path');
const {execFileSync} = require('node:child_process');

// Select only an explicitly configured helper or this source generation's own
// signed output. Never search other applications, users or disposable cohorts.
function inspectScreenCaptureHelper(helper) {
  const suffix = path.join('screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper');
  if (!path.isAbsolute(helper) || !helper.endsWith(path.sep + suffix) || fs.realpathSync(helper) !== helper || !fs.statSync(helper).isFile())
    throw Error('A canonical signed screen-capture helper is required');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R',
    '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', path.resolve(helper, '../../..')],
    {stdio: 'pipe', timeout: 15000});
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
    require('../../packages/desktop-app/scripts/utils/codex-computer-use-bundle.cjs').inspect(env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE);
  return env;
}
module.exports = {prepareNativeHelpers, inspectScreenCaptureHelper};
