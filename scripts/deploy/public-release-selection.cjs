'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { publicReleaseUrl } = require('./github-package-contract.cjs');

const PUBLIC_RELEASE_SELECTION_FILE = 'public-release-channel.json';
const stamp = s => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');

function profileReleaseUrl(packageName, profile) {
  const filename = path.join(profile, PUBLIC_RELEASE_SELECTION_FILE);
  let before;
  try { before = fs.lstatSync(filename); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  const canonical = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const directory = fs.lstatSync(profile);
  if (!path.isAbsolute(profile) || canonical(fs.realpathSync(profile)) !== canonical(path.resolve(profile)) ||
      !directory.isDirectory() || directory.isSymbolicLink() ||
      !before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 2048 ||
      process.platform !== 'win32' && (before.uid !== process.getuid() || (before.mode & 0o077) !== 0)) {
    throw Error('public-release-profile');
  }
  // Existing native profile custody supplies Windows ACL admission. This public
  // preference grants no identity or installation authority on either platform.
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (stamp(fs.fstatSync(fd)) !== stamp(before)) throw Error('public-release-profile');
    const bytes = Buffer.alloc(2049), size = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (size !== before.size || stamp(fs.fstatSync(fd)) !== stamp(before) ||
        stamp(fs.lstatSync(filename)) !== stamp(before)) throw Error('public-release-profile');
    const value = JSON.parse(bytes.subarray(0, size).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'package,releaseUrl,version' ||
        value.version !== 1 || value.package !== packageName || typeof value.releaseUrl !== 'string') {
      throw Error('public-release-profile');
    }
    return publicReleaseUrl(packageName, value.releaseUrl);
  } finally { fs.closeSync(fd); }
}

/** Capture the launch override now, then freeze the native profile preference on
 * the first update check, after the app has selected its persistent data root.
 * Invalid configuration stays an update error; it never falls back to stable.
 */
function createPublicReleaseSelection(packageName, launchValue, profile) {
  let initialized = false, selected, failure;
  return () => {
    if (!initialized) {
      initialized = true;
      try {
        selected = publicReleaseUrl(packageName, launchValue !== undefined
          ? launchValue : profile ? profileReleaseUrl(packageName, profile()) : undefined);
      } catch {
        failure = Error('public-release-selection');
      }
    }
    if (failure) throw failure;
    return selected;
  };
}

module.exports = { PUBLIC_RELEASE_SELECTION_FILE, createPublicReleaseSelection };
