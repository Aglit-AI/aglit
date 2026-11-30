const fs = require('node:fs');
const path = require('node:path');

// Resolve existing ancestors too: a fresh profile under a symlink must not evade
// the guard merely because its final directory has not been created yet.
function resolveStoragePath(value) {
  let current = path.resolve(value);
  const suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // A dangling symlink is not a safe new storage directory.
      let entry;
      try {
        entry = fs.lstatSync(current);
      } catch (statError) {
        if (statError.code !== 'ENOENT') throw statError;
      }
      if (entry?.isSymbolicLink()) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

// getUserDataPath() runs this on every storage path lookup; a verified pair stays verified.
const verifiedPairs = new Set();

function assertIsolatedDevUserDataPath(userDataPath, packagedUserDataPath) {
  const pairKey = `${userDataPath}\0${packagedUserDataPath}`;
  if (verifiedPairs.has(pairKey)) return;
  const candidate = resolveStoragePath(userDataPath);
  const packaged = resolveStoragePath(packagedUserDataPath);
  const relative = path.relative(packaged, candidate);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
    const error = new Error(
      'Development runtime state must be isolated; use AGLIT_DEV_USE_PACKAGED_USER_DATA=1 for API-backed shared data'
    );
    error.code = 'AGLIT_DEV_PROFILE_DENIED';
    throw error;
  }
  verifiedPairs.add(pairKey);
}

module.exports = { assertIsolatedDevUserDataPath };
