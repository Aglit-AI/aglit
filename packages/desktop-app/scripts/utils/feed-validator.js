const fs = require('node:fs');
const path = require('node:path');

function validateFeed(feedDir) {
  const manifestPath = path.join(feedDir, 'latest-mac.yml');

  if (!fs.existsSync(feedDir)) {
    return {
      ok: false,
      version: null,
      manifestPath,
      missing: ['feed directory'],
      files: [],
    };
  }

  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      version: null,
      manifestPath,
      missing: ['latest-mac.yml'],
      files: [],
    };
  }

  const raw = fs.readFileSync(manifestPath, 'utf8');
  const versionMatch = raw.match(/^version:\s*(.+)$/m);
  const version = versionMatch ? versionMatch[1].trim() : null;
  const pathMatch = raw.match(/^path:\s*(.+)$/m);
  const downloadPath = pathMatch ? pathMatch[1].trim() : null;
  const fileMatches = Array.from(raw.matchAll(/- url:\s*(\S+)/g));
  const files = new Set(fileMatches.map(match => match[1].trim()));

  if (downloadPath) {
    files.add(downloadPath);
  }

  const missing = [];
  for (const fileName of files) {
    if (!fileName) {
      continue;
    }
    const target = path.join(feedDir, fileName);
    if (!fs.existsSync(target)) {
      missing.push(fileName);
    }
  }

  for (const fileName of files) {
    if (!fileName) {
      continue;
    }

    if (fileName.endsWith('.zip') || fileName.endsWith('.dmg')) {
      const blockmapName = `${fileName}.blockmap`;
      const blockmapPath = path.join(feedDir, blockmapName);
      if (!fs.existsSync(blockmapPath)) {
        missing.push(blockmapName);
      }
    }
  }

  return {
    ok: missing.length === 0,
    version,
    manifestPath,
    missing,
    files: Array.from(files),
  };
}

module.exports = {
  validateFeed,
};
