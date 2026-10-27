#!/usr/bin/env node

/**
 * Bundle Node.js Runtime Script
 * Downloads and bundles Node.js v22.18.0 for self-contained MCP server execution
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync, execFileSync } = require('child_process');
const os = require('os');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const NODE_VERSION = 'v22.18.0';

// Find the desktop-app package directory regardless of where script is run from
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
const DIST_ELECTRON_DIR = resolveElectronDistDir({ packageDir: DESKTOP_APP_DIR });
const RUNTIME_DIR = path.join(DIST_ELECTRON_DIR, 'runtime');
const ARCHIVE_CACHE_DIR = path.join(os.homedir(), 'Library', 'Caches', 'aglit-ai', 'node-runtime');

// Platform-specific Node.js download URLs
const PLATFORM_CONFIGS = {
  darwin: arch => {
    const normalizedArch = arch === 'arm64' ? 'arm64' : 'x64';
    const filename = `node-${NODE_VERSION}-darwin-${normalizedArch}.tar.gz`;
    return {
      arch: normalizedArch,
      filename,
      executable: 'node',
      url: `https://nodejs.org/dist/${NODE_VERSION}/${filename}`,
    };
  },
  win32: () => {
    const filename = `node-${NODE_VERSION}-win-x64.zip`;
    return {
      arch: 'x64',
      filename,
      executable: 'node.exe',
      url: `https://nodejs.org/dist/${NODE_VERSION}/${filename}`,
    };
  },
  linux: arch => {
    const normalizedArch = arch === 'arm64' ? 'arm64' : 'x64';
    const filename = `node-${NODE_VERSION}-linux-${normalizedArch}.tar.xz`;
    return {
      arch: normalizedArch,
      filename,
      executable: 'node',
      url: `https://nodejs.org/dist/${NODE_VERSION}/${filename}`,
    };
  },
};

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
    console.log(`📁 Created directory: ${dirPath}`);
  }
}

function windowsTar() {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(executable) ? executable : null;
}

function runtimeVersion(executable, timeout) {
  if (process.platform === 'win32') {
    return execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 60000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  return execSync('"' + executable + '" --version', { encoding: 'utf8', windowsHide: true, ...(timeout === undefined ? {} : { timeout }) }).trim();
}

function isValidArchive(archivePath, filename) {
  if (!fs.existsSync(archivePath) || fs.statSync(archivePath).size <= 0) {
    return false;
  }
  try {
    if (filename.endsWith('.tar.gz')) {
      execSync(`gzip -t "${archivePath}"`, { stdio: 'ignore' });
    } else if (filename.endsWith('.tar.xz')) {
      execSync(`tar -tf "${archivePath}" >/dev/null`, { stdio: 'ignore' });
    } else if (filename.endsWith('.zip')) {
      if (process.platform === 'win32') {
        const tar = windowsTar();
        if (tar) {
          execFileSync(tar, ['-tf', archivePath], { stdio: 'ignore', windowsHide: true, timeout: 60000 });
        } else {
          execSync(
            `powershell -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::OpenRead('${archivePath.replace(/'/g, "''")}').Dispose()"`,
            { stdio: 'ignore', windowsHide: true }
          );
        }
      } else {
        execSync(`unzip -tq "${archivePath}"`, { stdio: 'ignore' });
      }
    }
    return true;
  } catch {
    return false;
  }
}

function downloadFile(url, outputPath) {
  return new Promise((resolve, reject) => {
    console.log(`⬇️  Downloading: ${url}`);

    const tempPath = `${outputPath}.download`;
    fs.rmSync(tempPath, { force: true });
    const file = fs.createWriteStream(tempPath);
    let settled = false;

    const fail = error => {
      if (settled) {
        return;
      }
      settled = true;
      file.destroy();
      fs.rmSync(tempPath, { force: true });
      reject(error);
    };

    https
      .get(url, response => {
        if (response.statusCode === 302 || response.statusCode === 301) {
          // Handle redirects
          file.destroy();
          fs.rmSync(tempPath, { force: true });
          return downloadFile(response.headers.location, outputPath).then(resolve).catch(reject);
        }

        if (response.statusCode !== 200) {
          fail(new Error(`Download failed with status: ${response.statusCode}`));
          return;
        }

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
          file.close(error => {
            if (error) {
              fail(error);
              return;
            }
            fs.renameSync(tempPath, outputPath);
            settled = true;
            console.log('\n✅ Download completed');
            resolve();
          });
        });

        file.on('error', err => {
          fail(err);
        });
      })
      .on('error', fail);
  });
}

function extractAndInstall(archivePath, platformConfig) {
  const extractDir = path.join(RUNTIME_DIR, 'temp');
  ensureDirectoryExists(extractDir);

  console.log(`📦 Extracting: ${archivePath}`);

  try {
    if (platformConfig.filename.endsWith('.tar.gz')) {
      execSync(`tar -xzf "${archivePath}" -C "${extractDir}"`, { stdio: 'inherit' });
    } else if (platformConfig.filename.endsWith('.tar.xz')) {
      execSync(`tar -xf "${archivePath}" -C "${extractDir}"`, { stdio: 'inherit' });
    } else if (platformConfig.filename.endsWith('.zip')) {
      // Extract only the Windows runtime binary; retain PowerShell for older hosts.
      if (process.platform === 'win32') {
        const tar = windowsTar();
        if (tar) {
          const member = path.posix.join(path.basename(platformConfig.filename, '.zip'), platformConfig.executable);
          execFileSync(tar, ['-xf', archivePath, '-C', extractDir, member], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, timeout: 60000 });
        } else {
          execSync(
            `powershell -NoProfile -NonInteractive -Command "Expand-Archive -LiteralPath \\"${archivePath}\\" -DestinationPath \\"${extractDir}\\" -Force"`,
            { stdio: 'inherit', windowsHide: true }
          );
        }
      } else {
        execSync(`unzip -q "${archivePath}" -d "${extractDir}"`, { stdio: 'inherit' });
      }
    }

    // Find the extracted node binary
    // Extract directory name from archive filename (e.g., node-v22.18.0-win-x64.zip -> node-v22.18.0-win-x64)
    const archiveBasename = path.basename(
      platformConfig.filename,
      path.extname(platformConfig.filename)
    );
    // Handle .tar.gz double extension
    const dirName = archiveBasename.replace(/\.tar$/, '');
    const extractedDir = path.join(extractDir, dirName);

    // On Windows, node.exe is in root; on Unix it's in bin/
    const sourceBinary =
      process.platform === 'win32'
        ? path.join(extractedDir, platformConfig.executable)
        : path.join(extractedDir, 'bin', platformConfig.executable);

    const targetBinary = path.join(RUNTIME_DIR, platformConfig.executable);

    // Copy the node binary to runtime directory
    if (fs.existsSync(sourceBinary)) {
      const sourceInfo = fs.lstatSync(sourceBinary);
      if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) throw new Error('Regular extracted Node.js binary required');
      fs.copyFileSync(sourceBinary, targetBinary);

      // Set executable permissions on Unix-like systems
      if (process.platform !== 'win32') {
        fs.chmodSync(targetBinary, 0o755);

        // Clear extended attributes on macOS to prevent security blocking
        if (process.platform === 'darwin') {
          try {
            execSync(`xattr -c "${targetBinary}"`, { stdio: 'inherit' });
            console.log(`🔓 Cleared macOS extended attributes`);
          } catch (error) {
            console.warn(`⚠️  Could not clear extended attributes: ${error.message}`);
          }
        }
      }

      console.log(`✅ Installed Node.js binary: ${targetBinary}`);
    } else {
      throw new Error(`Node.js binary not found at: ${sourceBinary}`);
    }

    // Clean up
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.unlinkSync(archivePath);
  } catch (error) {
    console.error(`❌ Extraction failed: ${error.message}`);
    throw error;
  }
}

async function bundleNodejs() {
  console.log('🚀 Bundling Node.js Runtime for MCP Servers');
  console.log(`📋 Target Version: ${NODE_VERSION}`);
  console.log(`💻 Platform: ${process.platform}-${process.arch}`);

  const platformConfig = getCurrentPlatform();
  const targetBinary = path.join(RUNTIME_DIR, platformConfig.executable);

  // Check if already installed
  if (fs.existsSync(targetBinary)) {
    try {
      const version = runtimeVersion(targetBinary);
      if (version === NODE_VERSION) {
        console.log(`✅ Node.js ${NODE_VERSION} already bundled at: ${targetBinary}`);
        return;
      } else {
        console.log(`🔄 Found different version (${version}), updating to ${NODE_VERSION}`);
      }
    } catch (error) {
      console.log(`🔄 Existing binary invalid, re-downloading`);
    }
  }

  // Ensure runtime directory exists
  ensureDirectoryExists(RUNTIME_DIR);

  // Download Node.js archive through a persistent cache so managed deploys do not
  // depend on a fresh external download after clean:dist removes dist-electron.
  ensureDirectoryExists(ARCHIVE_CACHE_DIR);
  const cachedArchivePath = path.join(ARCHIVE_CACHE_DIR, platformConfig.filename);
  if (!isValidArchive(cachedArchivePath, platformConfig.filename)) {
    fs.rmSync(cachedArchivePath, { force: true });
    await downloadFile(platformConfig.url, cachedArchivePath);
  } else {
    console.log(`✅ Using cached Node.js archive: ${cachedArchivePath}`);
  }
  if (!isValidArchive(cachedArchivePath, platformConfig.filename)) {
    throw new Error(`Downloaded Node.js archive is invalid: ${cachedArchivePath}`);
  }

  const archivePath = path.join(RUNTIME_DIR, platformConfig.filename);
  fs.copyFileSync(cachedArchivePath, archivePath);

  // Extract and install
  extractAndInstall(archivePath, platformConfig);

  // Verify installation
  try {
    const version = runtimeVersion(targetBinary, 5000);
    console.log(`✅ Successfully bundled Node.js ${version} at: ${targetBinary}`);
  } catch (error) {
    console.warn(`⚠️  Verification failed: ${error.message}`);
    console.log(`ℹ️  Binary installed at: ${targetBinary}`);

    // On macOS, verification may fail due to security policies, but the binary is likely fine
    if (process.platform === 'darwin') {
      console.log(`ℹ️  macOS security may be blocking automated verification.`);
      console.log(`ℹ️  The binary has been installed and should work when Electron runs it.`);
      console.log(
        `⚠️  If you encounter issues, you may need to allow the binary in System Settings.`
      );
    } else {
      // On non-macOS platforms, verification failure is a real problem
      throw new Error(`Failed to verify bundled Node.js: ${error.message}`);
    }
  }
}

// Run the bundling process
if (require.main === module) {
  bundleNodejs().catch(error => {
    console.error(`❌ Node.js bundling failed: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { bundleNodejs };
