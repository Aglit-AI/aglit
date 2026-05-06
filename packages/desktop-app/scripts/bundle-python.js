#!/usr/bin/env node

/**
 * Bundle Python Runtime Script
 * Downloads python-build-standalone for self-contained Python execution.
 *
 * Uses python-build-standalone releases from:
 * https://github.com/indygreg/python-build-standalone
 *
 * These are fully relocatable Python distributions that don't depend on
 * system Python installations.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync, execSync, spawnSync } = require('child_process');

// Python version to bundle - must match what venvs were created with.
// Windows runtime venv archives are currently built against CPython 3.12.8.
const PYTHON_VERSION = process.platform === 'win32' ? '3.12.8' : '3.11.11';
// Release date tag from python-build-standalone (used in download URL + filename).
const STANDALONE_RELEASE = process.platform === 'win32' ? '20241205' : '20250106';

// Find the desktop-app package directory
function findDesktopAppDir() {
  let currentDir = __dirname;
  while (currentDir !== path.dirname(currentDir)) {
    const packageJsonPath = path.join(currentDir, 'package.json');
    if (fs.existsSync(packageJsonPath)) {
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      if (packageJson.name === '@aglit-ai/desktop-app') {
        return currentDir;
      }
    }
    currentDir = path.dirname(currentDir);
  }
  throw new Error('Could not find @aglit-ai/desktop-app package directory');
}

const DESKTOP_APP_DIR = findDesktopAppDir();
const PYTHON_DIR = path.join(DESKTOP_APP_DIR, 'resources', 'python-standalone');

// Platform-specific download URLs for python-build-standalone
// Format: cpython-{version}+{release}-{arch}-{os}-{variant}-install_only_stripped.tar.gz
const PLATFORM_CONFIGS = {
  darwin: arch => {
    const normalizedArch = arch === 'arm64' ? 'aarch64' : 'x86_64';
    const filename = `cpython-${PYTHON_VERSION}+${STANDALONE_RELEASE}-${normalizedArch}-apple-darwin-install_only_stripped.tar.gz`;
    return {
      arch: normalizedArch,
      filename,
      pythonBinary: 'bin/python3.11',
      url: `https://github.com/indygreg/python-build-standalone/releases/download/${STANDALONE_RELEASE}/${filename}`,
    };
  },
  win32: () => {
    const filename = `cpython-${PYTHON_VERSION}+${STANDALONE_RELEASE}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`;
    return {
      arch: 'x86_64',
      filename,
      pythonBinary: 'python.exe',
      url: `https://github.com/indygreg/python-build-standalone/releases/download/${STANDALONE_RELEASE}/${filename}`,
    };
  },
  linux: arch => {
    const normalizedArch = arch === 'arm64' ? 'aarch64' : 'x86_64';
    const filename = `cpython-${PYTHON_VERSION}+${STANDALONE_RELEASE}-${normalizedArch}-unknown-linux-gnu-install_only_stripped.tar.gz`;
    return {
      arch: normalizedArch,
      filename,
      pythonBinary: 'bin/python3.11',
      url: `https://github.com/indygreg/python-build-standalone/releases/download/${STANDALONE_RELEASE}/${filename}`,
    };
  },
};

function log(msg) {
  console.log(`[bundle-python] ${msg}`);
}

function verifyBundledPython(pythonBinary, pythonDir) {
  // `python --version` can succeed even when stdlib is missing (Python may exit early),
  // so also run a small import check to ensure the distribution is actually usable.
  //
  // Keep this lightweight and deterministic: no network, no pip.
  const versionResult = spawnSync(pythonBinary, ['--version'], { encoding: 'utf8', timeout: 5000 });
  const version = (versionResult.stdout || versionResult.stderr || '').trim();
  const wantPrefix = PYTHON_VERSION.split('.').slice(0, 2).join('.');
  const versionOk = Boolean(version) && version.includes(wantPrefix);

  // Fast filesystem sanity checks (especially useful on macOS where execution can be blocked).
  const hasStdlib =
    process.platform === 'win32'
      ? fs.existsSync(path.join(pythonDir, 'Lib', 'encodings', '__init__.py')) ||
        fs.existsSync(path.join(pythonDir, 'python312.zip'))
      : fs.existsSync(path.join(pythonDir, 'lib'));

  // On macOS, verification can be blocked by Gatekeeper/xattrs even if the files are fine.
  // Avoid deleting/re-downloading in that case; before-pack clears xattrs anyway.
  const shouldRunImportCheck = process.platform !== 'darwin';
  let importOk = true;
  if (shouldRunImportCheck) {
    const importResult = spawnSync(
      pythonBinary,
      ['-c', 'import encodings, ssl, sqlite3; print("ok")'],
      { encoding: 'utf8', timeout: 10000 }
    );
    importOk = importResult.status === 0;
  }

  return { versionOk, hasStdlib, importOk };
}

function getCurrentPlatform() {
  const platform = process.platform;
  const arch = process.arch;

  const resolver = PLATFORM_CONFIGS[platform];
  if (!resolver) {
    throw new Error(`Unsupported platform: ${platform}`);
  }

  const config = typeof resolver === 'function' ? resolver(arch) : resolver;
  if (!config) {
    throw new Error(`Unsupported architecture '${arch}' on platform '${platform}'`);
  }

  return config;
}

function ensureDirectoryExists(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
    log(`📁 Created directory: ${dirPath}`);
  }
}

function downloadFile(url, outputPath) {
  return new Promise((resolve, reject) => {
    log(`⬇️  Downloading: ${url}`);

    const makeRequest = requestUrl => {
      const protocol = requestUrl.startsWith('https') ? https : require('http');

      protocol
        .get(requestUrl, response => {
          if (response.statusCode === 302 || response.statusCode === 301) {
            // Handle redirects
            return makeRequest(response.headers.location);
          }

          if (response.statusCode !== 200) {
            reject(new Error(`Download failed with status: ${response.statusCode}`));
            return;
          }

          const file = fs.createWriteStream(outputPath);
          const totalSize = parseInt(response.headers['content-length'], 10);
          let downloadedSize = 0;

          response.on('data', chunk => {
            downloadedSize += chunk.length;
            if (totalSize) {
              const percent = ((downloadedSize / totalSize) * 100).toFixed(1);
              process.stdout.write(
                `\r⬇️  Downloaded: ${percent}% (${(downloadedSize / 1024 / 1024).toFixed(1)} MB)`
              );
            }
          });

          response.pipe(file);

          file.on('finish', () => {
            file.close();
            console.log('\n✅ Download completed');
            resolve();
          });

          file.on('error', err => {
            fs.unlink(outputPath, () => {}); // Clean up failed download
            reject(err);
          });
        })
        .on('error', reject);
    };

    makeRequest(url);
  });
}

function resolveTarExecutable() {
  if (process.platform !== 'win32') {
    return 'tar';
  }

  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    process.env.AGLIT_TAR_PATH,
    path.join(systemRoot, 'System32', 'tar.exe'),
    path.join(systemRoot, 'System32', 'bsdtar.exe'),
    'tar.exe',
    'tar',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!candidate.includes('\\') && !candidate.includes('/')) {
      return candidate;
    }
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Continue to next candidate.
    }
  }

  return 'tar';
}

function pruneNonRuntimePythonFiles(pythonDir) {
  if (process.platform !== 'win32') {
    return;
  }

  const removablePaths = [
    path.join(pythonDir, 'share', 'man'),
    path.join(pythonDir, 'share', 'doc'),
    path.join(pythonDir, 'lib', 'pkgconfig'),
  ];

  for (const targetPath of removablePaths) {
    if (fs.existsSync(targetPath)) {
      fs.rmSync(targetPath, { recursive: true, force: true });
      log(`🧹 Removed non-runtime Python path: ${targetPath}`);
    }
  }

  const walk = currentPath => {
    const entries = fs.readdirSync(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);
      const stats = fs.lstatSync(entryPath);
      if (stats.isSymbolicLink()) {
        fs.rmSync(entryPath, { recursive: true, force: true });
        log(`🧹 Removed Python symlink: ${entryPath}`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(entryPath);
      }
    }
  };

  walk(pythonDir);
}

function extractPython(archivePath, platformConfig) {
  log(`📦 Extracting Python...`);

  try {
    // Extract to python-standalone directory
    // The archive contains a 'python' directory with the full installation
    if (process.platform === 'win32') {
      execFileSync(resolveTarExecutable(), ['-xzf', archivePath, '-C', PYTHON_DIR], {
        stdio: 'inherit',
      });
    } else {
      execFileSync('tar', ['-xzf', archivePath, '-C', PYTHON_DIR], { stdio: 'inherit' });
    }

    // The extracted structure is: python-standalone/python/bin/python3.11
    const pythonBinary = path.join(PYTHON_DIR, 'python', platformConfig.pythonBinary);

    if (!fs.existsSync(pythonBinary)) {
      throw new Error(`Python binary not found at: ${pythonBinary}`);
    }

    pruneNonRuntimePythonFiles(path.join(PYTHON_DIR, 'python'));

    // Set executable permissions on Unix-like systems
    if (process.platform !== 'win32') {
      fs.chmodSync(pythonBinary, 0o755);

      // Clear extended attributes on macOS
      if (process.platform === 'darwin') {
        try {
          execSync(`xattr -cr "${path.join(PYTHON_DIR, 'python')}"`, { stdio: 'pipe' });
          log(`🔓 Cleared macOS extended attributes`);
        } catch (error) {
          // Ignore errors - may not have xattr
        }
      }
    }

    log(`✅ Extracted Python to: ${path.join(PYTHON_DIR, 'python')}`);

    // Clean up archive
    fs.unlinkSync(archivePath);
  } catch (error) {
    log(`❌ Extraction failed: ${error.message}`);
    throw error;
  }
}

async function bundlePython() {
  log('🐍 Bundling Python Runtime');
  log(`📋 Target Version: ${PYTHON_VERSION}`);
  log(`💻 Platform: ${process.platform}-${process.arch}`);

  const platformConfig = getCurrentPlatform();
  const pythonDir = path.join(PYTHON_DIR, 'python');
  const pythonBinary = path.join(pythonDir, platformConfig.pythonBinary);

  // Check if already installed
  if (fs.existsSync(pythonBinary)) {
    try {
      pruneNonRuntimePythonFiles(pythonDir);
      const { versionOk, hasStdlib, importOk } = verifyBundledPython(pythonBinary, pythonDir);
      if (versionOk && hasStdlib && importOk) {
        log(`✅ Python ${PYTHON_VERSION} already bundled at: ${pythonDir}`);
        return pythonDir;
      } else {
        log(
          `🔄 Bundled Python failed verification (versionOk=${versionOk}, hasStdlib=${hasStdlib}, importOk=${importOk}); re-downloading ${PYTHON_VERSION}`
        );
        fs.rmSync(pythonDir, { recursive: true, force: true });
      }
    } catch (error) {
      log(`🔄 Existing binary invalid, re-downloading`);
      fs.rmSync(pythonDir, { recursive: true, force: true });
    }
  }

  // Ensure directory exists
  ensureDirectoryExists(PYTHON_DIR);

  // Download Python archive
  const archivePath = path.join(PYTHON_DIR, platformConfig.filename);
  await downloadFile(platformConfig.url, archivePath);

  // Extract
  extractPython(archivePath, platformConfig);

  // Verify installation
  try {
    const result = spawnSync(pythonBinary, ['--version'], { encoding: 'utf8', timeout: 5000 });
    const version = result.stdout?.trim() || result.stderr?.trim();
    log(`✅ Successfully bundled ${version} at: ${pythonDir}`);
  } catch (error) {
    log(`⚠️  Verification failed: ${error.message}`);
    if (process.platform === 'darwin') {
      log(
        `ℹ️  macOS security may be blocking verification. Binary should work when Electron runs it.`
      );
    } else {
      throw new Error(`Failed to verify bundled Python: ${error.message}`);
    }
  }

  return pythonDir;
}

/**
 * Get the path to the bundled Python binary
 */
function getBundledPythonPath() {
  const platformConfig = getCurrentPlatform();
  return path.join(PYTHON_DIR, 'python', platformConfig.pythonBinary);
}

/**
 * Check if bundled Python is available
 */
function isBundledPythonAvailable() {
  const pythonPath = getBundledPythonPath();
  if (!fs.existsSync(pythonPath)) {
    return false;
  }
  try {
    const pythonDir = path.dirname(pythonPath);
    const { versionOk, hasStdlib, importOk } = verifyBundledPython(pythonPath, pythonDir);
    return versionOk && hasStdlib && importOk;
  } catch {
    return false;
  }
}

// Run the bundling process
if (require.main === module) {
  bundlePython().catch(error => {
    console.error(`❌ Python bundling failed: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { bundlePython, getBundledPythonPath, isBundledPythonAvailable, PYTHON_DIR };
