'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Read only, bounded and fail closed. Never follow symlinks: recursive rm also
// unlinks them without removing their external targets. Include partial archives
// and exports; success markers alone cannot protect interrupted legacy builds.
function hasReleaseArtifacts(root, { maxEntries = 1000000 } = {}) {
  const pending = [root];
  let visited = 0;
  try {
    while (pending.length) {
      const current = pending.pop();
      const stat = fs.lstatSync(current);
      if (/\.(ipa|xcarchive)$/i.test(path.basename(current)) ||
          path.basename(current) === '.aglit-release-output.json') return true;
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      for (const child of fs.readdirSync(current)) {
        if (++visited > maxEntries) return true;
        pending.push(path.join(current, child));
      }
    }
    return false;
  } catch (error) {
    // A missing root is safe; unreadable or concurrently changing trees are not.
    return error.code !== 'ENOENT' || fs.existsSync(root);
  }
}
module.exports = { hasReleaseArtifacts };
