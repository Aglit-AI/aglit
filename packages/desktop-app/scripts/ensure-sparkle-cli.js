#!/usr/bin/env node

const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const version = (process.env.AGLIT_SPARKLE_VERSION || '2.6.4').trim();
const downloadUrl =
  process.env.AGLIT_SPARKLE_DOWNLOAD_URL ||
  `https://github.com/sparkle-project/Sparkle/releases/download/${version}/Sparkle-${version}.tar.xz`;

const resourcesDir = path.join(__dirname, '..', 'resources', 'sparkle-cli');
const sparkleAppPath = path.join(resourcesDir, 'sparkle.app', 'Contents', 'MacOS', 'sparkle');
const generateAppcastPath = path.join(resourcesDir, 'bin', 'generate_appcast');
const generateKeysPath = path.join(resourcesDir, 'bin', 'generate_keys');
const binaryDeltaPath = path.join(resourcesDir, 'bin', 'BinaryDelta');

function log(message) {
  console.log(`✨ [Sparkle] ${message}`);
}

function normalizeFrameworkSymlinks(sparkleAppRoot) {
  const frameworkPath = path.join(sparkleAppRoot, 'Contents', 'Frameworks', 'Sparkle.framework');
  const versionsDir = path.join(frameworkPath, 'Versions');
  if (!fs.existsSync(versionsDir)) {
    return;
  }

  const versionDirs = fs
    .readdirSync(versionsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'Current')
    .map(entry => entry.name);

  if (versionDirs.length === 0) {
    return;
  }

  const versionName = versionDirs[0];
  const currentLink = path.join(versionsDir, 'Current');

  try {
    fs.rmSync(currentLink, { force: true, recursive: true });
  } catch {}
  fs.symlinkSync(versionName, currentLink);

  const linkNames = ['Sparkle', 'Autoupdate', 'Updater.app', 'Resources', 'XPCServices'];
  for (const name of linkNames) {
    const linkPath = path.join(frameworkPath, name);
    try {
      fs.rmSync(linkPath, { force: true, recursive: true });
    } catch {}
    fs.symlinkSync(path.join('Versions', 'Current', name), linkPath);
  }

  log('Normalized Sparkle.framework symlinks.');
}

function ensureDir(target) {
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true });
  }
}

function ensureSparkleTools() {
  if (
    fs.existsSync(sparkleAppPath) &&
    fs.existsSync(generateAppcastPath) &&
    fs.existsSync(generateKeysPath) &&
    fs.existsSync(binaryDeltaPath)
  ) {
    try {
      fs.accessSync(sparkleAppPath, fs.constants.X_OK);
    } catch {
      try {
        fs.chmodSync(sparkleAppPath, 0o755);
        log('Fixed sparkle binary permissions.');
      } catch (error) {
        log(`⚠️ Failed to chmod sparkle binary: ${error?.message || error}`);
      }
    }
    for (const toolPath of [generateAppcastPath, generateKeysPath, binaryDeltaPath]) {
      try {
        fs.accessSync(toolPath, fs.constants.X_OK);
      } catch {
        try {
          fs.chmodSync(toolPath, 0o755);
          log(`Fixed permissions for ${path.basename(toolPath)}.`);
        } catch (error) {
          log(`⚠️ Failed to chmod ${path.basename(toolPath)}: ${error?.message || error}`);
        }
      }
    }
    normalizeFrameworkSymlinks(path.join(resourcesDir, 'sparkle.app'));
    log('Sparkle CLI already present; skipping download.');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sparkle-'));
  const archivePath = path.join(tmpDir, `Sparkle-${version}.tar.xz`);

  log(`Downloading Sparkle ${version}...`);
  execSync(`curl -L --fail --retry 3 -o "${archivePath}" "${downloadUrl}"`, {
    stdio: 'inherit',
  });

  log('Extracting Sparkle archive...');
  execSync(`tar -xJf "${archivePath}" -C "${tmpDir}"`, { stdio: 'inherit' });

  const sparkleAppSrcCandidates = [
    path.join(tmpDir, 'sparkle.app'),
    path.join(tmpDir, 'Sparkle.app'),
  ];
  const sparkleAppSrc = sparkleAppSrcCandidates.find(p => fs.existsSync(p));
  const generateAppcastSrc = path.join(tmpDir, 'bin', 'generate_appcast');
  const generateKeysSrc = path.join(tmpDir, 'bin', 'generate_keys');
  const binaryDeltaSrc = path.join(tmpDir, 'bin', 'BinaryDelta');

  if (
    !sparkleAppSrc ||
    !fs.existsSync(generateAppcastSrc) ||
    !fs.existsSync(generateKeysSrc) ||
    !fs.existsSync(binaryDeltaSrc)
  ) {
    throw new Error(
      'Sparkle archive missing sparkle.app, generate_appcast, generate_keys, or BinaryDelta'
    );
  }

  ensureDir(resourcesDir);
  ensureDir(path.join(resourcesDir, 'bin'));

  log('Copying sparkle.app...');
  fs.rmSync(path.join(resourcesDir, 'sparkle.app'), { recursive: true, force: true });
  fs.cpSync(sparkleAppSrc, path.join(resourcesDir, 'sparkle.app'), { recursive: true });
  normalizeFrameworkSymlinks(path.join(resourcesDir, 'sparkle.app'));
  try {
    fs.chmodSync(sparkleAppPath, 0o755);
  } catch (error) {
    log(`⚠️ Failed to chmod sparkle binary: ${error?.message || error}`);
  }

  log('Copying generate_appcast...');
  fs.copyFileSync(generateAppcastSrc, generateAppcastPath);
  fs.chmodSync(generateAppcastPath, 0o755);

  log('Copying generate_keys...');
  fs.copyFileSync(generateKeysSrc, generateKeysPath);
  fs.chmodSync(generateKeysPath, 0o755);

  log('Copying BinaryDelta...');
  fs.copyFileSync(binaryDeltaSrc, binaryDeltaPath);
  fs.chmodSync(binaryDeltaPath, 0o755);

  log('Sparkle tools ready.');
}

if (require.main === module) {
  if (process.platform !== 'darwin') {
    log('Skipping Sparkle tools setup on non-macOS platform.');
    process.exit(0);
  }

  ensureSparkleTools();
}

module.exports = {
  ensureSparkleTools,
};
