const path = require('path');

function normalizeDistDirInput(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
}

function resolveElectronDistDir(options = {}) {
  const packageDir = options.packageDir || path.resolve(__dirname, '..', '..');
  const fallbackDirName = options.defaultDirName || 'dist-electron';
  const configuredDir =
    normalizeDistDirInput(process.env.AGLIT_ELECTRON_DIST_DIR) || fallbackDirName;

  return path.isAbsolute(configuredDir) ? configuredDir : path.join(packageDir, configuredDir);
}

function resolveElectronMainEntry(options = {}) {
  const packageDir = options.packageDir || path.resolve(__dirname, '..', '..');
  return path.join(
    resolveElectronDistDir({ ...options, packageDir }),
    'desktop-app',
    'electron',
    'main.js'
  );
}

module.exports = {
  resolveElectronDistDir,
  resolveElectronMainEntry,
};
