'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const driver = '/Library/Audio/Plug-Ins/HAL/BlackHole2ch.driver';
const signingRequirement = '=identifier "audio.existential.BlackHole2ch" and anchor apple generic and certificate leaf[subject.OU] = "Q5C99V536K"';
function run(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 20000, shell: false, ...options });
  if (result.error || result.status !== 0) throw Error('macOS audio setup failed; existing audio configuration was preserved.');
  return result.stdout || '';
}
function status() {
  if (process.platform !== 'darwin') return { supported: false, installed: false };
  if (!fs.existsSync(driver)) return { supported: true, installed: false };
  const stat = fs.lstatSync(driver);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0) throw Error('Existing BlackHole driver needs review; it will not be replaced.');
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', signingRequirement, driver]);
  const version = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', driver + '/Contents/Info.plist']).trim();
  const devices = run('/usr/sbin/system_profiler', ['SPAudioDataType', '-json', '-timeout', '10']);
  return { supported: true, installed: true, version, restartRequired: !devices.includes('"BlackHole 2ch"') };
}
function setup({ interactive = false } = {}) {
  const current = status();
  if (!current.supported || current.installed) return current;
  // Preserve other variants: the vendor installer may alter all BlackHole bundles.
  if (fs.readdirSync('/Library/Audio/Plug-Ins/HAL').some(name => /^BlackHole.*ch\.driver$/.test(name)))
    throw Error('Another BlackHole variant is installed. Select it in the remote app instead of replacing it.');
  if (!interactive) return { ...current, actionRequired: 'Run aglit audio setup in an interactive terminal to install BlackHole 2ch.' };
  const brew = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find(file => fs.existsSync(file));
  if (!brew) return { ...current, actionRequired: 'Install Homebrew, then run aglit audio setup. See https://brew.sh/.' };
  // Homebrew verifies the official cask package. Administrator approval stays in
  // the user's terminal. Never restart CoreAudio or change their default devices.
  run(brew, ['install', '--cask', 'homebrew/cask/blackhole-2ch'], { stdio: 'inherit', timeout: 180000,
    env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1' } });
  const installed = status();
  if (!installed.installed) throw Error('BlackHole installation did not produce a verified driver.');
  return installed;
}
module.exports = { status, setup };
