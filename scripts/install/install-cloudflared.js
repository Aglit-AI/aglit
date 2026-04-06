#!/usr/bin/env node

/**
 * Cloudflared Installation Script
 *
 * Automatically installs cloudflared for TryCloudflare tunnel support
 * Supports macOS, Linux, and Windows
 */

const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');

// 2025.11.1 regressed quick-tunnel creation for our Anywhere Access flow.
// Keep a known-good default until upstream stabilizes again.
const CLOUDFLARED_VERSION = '2025.8.1';

function expandHome(inputPath) {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function resolveUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return expandHome(override);
  }

  const appName = process.env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

const INSTALL_DIR = path.join(resolveUserDataPath(), 'bin');

class CloudflaredInstaller {
  constructor() {
    this.platform = os.platform();
    this.arch = os.arch();
    this.isDebug = process.env.DEBUG === 'true';
  }

  log(message) {
    console.log(`[CloudflaredInstaller] ${message}`);
  }

  debug(message) {
    if (this.isDebug) {
      console.log(`[DEBUG] ${message}`);
    }
  }

  async checkIfInstalled() {
    const binaryName = this.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const localPath = path.join(INSTALL_DIR, binaryName);
    if (!fs.existsSync(localPath)) {
      this.debug(`cloudflared not found at ${localPath}`);
      return false;
    }

    try {
      const output = await this.execCommand(`"${localPath}" --version`);
      this.log(`✅ cloudflared already installed: ${output.trim()}`);
      return true;
    } catch {
      return false;
    }
  }

  async createInstallDirectory() {
    try {
      await fs.promises.mkdir(INSTALL_DIR, { recursive: true });
      this.log(`📁 Created install directory: ${INSTALL_DIR}`);
    } catch (error) {
      throw new Error(`Failed to create install directory: ${error.message}`);
    }
  }

  getDownloadInfo() {
    const downloads = {
      'darwin-x64': 'cloudflared-darwin-amd64.tgz',
      'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
      'linux-x64': 'cloudflared-linux-amd64',
      'linux-arm64': 'cloudflared-linux-arm64',
      'win32-x64': 'cloudflared-windows-amd64.exe',
      'win32-arm64': 'cloudflared-windows-amd64.exe'
    };

    const platformKey = `${this.platform}-${this.arch}`;
    const filename = downloads[platformKey];

    if (!filename) {
      throw new Error(`Unsupported platform: ${platformKey}`);
    }

    return {
      url: `https://github.com/cloudflare/cloudflared/releases/latest/download/${filename}`,
      filename,
      isTarball: filename.endsWith('.tgz'),
      isWindows: this.platform === 'win32'
    };
  }

  async downloadWithNode(url, destination) {
    const download = (downloadUrl) => new Promise((resolve, reject) => {
      const client = downloadUrl.startsWith('https') ? https : http;
      const request = client.get(downloadUrl, (response) => {
        const statusCode = response.statusCode || 0;

        if (statusCode >= 300 && statusCode < 400 && response.headers.location) {
          response.resume();
          resolve(download(response.headers.location));
          return;
        }

        if (statusCode !== 200) {
          response.resume();
          reject(new Error(`Download failed with status ${statusCode}`));
          return;
        }

        const fileStream = fs.createWriteStream(destination);
        response.pipe(fileStream);
        fileStream.on('finish', () => {
          fileStream.close(resolve);
        });
        fileStream.on('error', (err) => {
          fileStream.close(() => {
            fs.unlink(destination, () => reject(err));
          });
        });
      });

      request.on('error', (err) => {
        fs.unlink(destination, () => reject(err));
      });
    });

    await download(url);
  }

  async downloadCloudflared() {
    const downloadInfo = this.getDownloadInfo();
    this.log(`📥 Downloading cloudflared for ${this.platform}-${this.arch}...`);
    this.debug(`Download URL: ${downloadInfo.url}`);

    const downloadPath = path.join(INSTALL_DIR, downloadInfo.filename);

    try {
      // Use curl for download (available on most systems)
      await this.execCommand(`curl -L -o "${downloadPath}" "${downloadInfo.url}"`);
      this.log(`✅ Downloaded to: ${downloadPath}`);
      return { downloadPath, downloadInfo };
    } catch (error) {
      this.log(`⚠️ curl download failed, retrying with Node HTTP: ${error.message}`);
      try {
        await this.downloadWithNode(downloadInfo.url, downloadPath);
        this.log(`✅ Downloaded to: ${downloadPath}`);
        return { downloadPath, downloadInfo };
      } catch (nodeError) {
        throw new Error(`Failed to download cloudflared: ${nodeError.message || nodeError}`);
      }
    }
  }

  async extractAndInstall(downloadPath, downloadInfo) {
    const binaryName = downloadInfo.isWindows ? 'cloudflared.exe' : 'cloudflared';
    const finalPath = path.join(INSTALL_DIR, binaryName);

    try {
      if (downloadInfo.isTarball) {
        // Extract tarball
        this.log(`📦 Extracting tarball...`);
        await this.execCommand(`tar -xzf "${downloadPath}" -C "${INSTALL_DIR}"`);
      } else {
        // Copy binary directly
        this.log(`📦 Installing binary...`);
        await fs.promises.copyFile(downloadPath, finalPath);
      }

      // Make executable on Unix systems
      if (!downloadInfo.isWindows) {
        await fs.promises.chmod(finalPath, 0o755);
      }

      // Clean up download file
      await fs.promises.unlink(downloadPath);

      this.log(`✅ cloudflared installed to: ${finalPath}`);
      return finalPath;
    } catch (error) {
      throw new Error(`Failed to extract/install cloudflared: ${error.message}`);
    }
  }

  async addToPath() {
    // Intentionally no-op.
    // The desktop app resolves cloudflared via explicit local paths and should not
    // rely on globally configured PATH entries.
  }

  async testInstallation() {
    const binaryName = this.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const binaryPath = path.join(INSTALL_DIR, binaryName);

    try {
      const output = await this.execCommand(`"${binaryPath}" --version`);
      this.log(`✅ Installation test successful: ${output.trim()}`);
      return true;
    } catch (error) {
      this.log(`❌ Installation test failed: ${error.message}`);
      return false;
    }
  }

  async execCommand(command) {
    return new Promise((resolve, reject) => {
      this.debug(`Executing: ${command}`);
      exec(command, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`Command failed: ${error.message}\nstderr: ${stderr}`));
        } else {
          resolve(stdout);
        }
      });
    });
  }

  async install() {
    try {
      this.log('🚀 Starting cloudflared installation...');

      // Check if already installed
      if (await this.checkIfInstalled()) {
        this.log('🎉 cloudflared is already available!');
        return true;
      }

      // Create install directory
      await this.createInstallDirectory();

      // Download cloudflared
      const { downloadPath, downloadInfo } = await this.downloadCloudflared();

      // Extract and install
      await this.extractAndInstall(downloadPath, downloadInfo);

      // Add to PATH
      await this.addToPath();

      // Test installation
      const testResult = await this.testInstallation();

      if (testResult) {
        this.log('🎉 cloudflared installation completed successfully!');
        this.log('');
        this.log('🌐 You can now create TryCloudflare tunnels:');
        this.log('   cloudflared tunnel --url localhost:8081');
        this.log('');
        return true;
      } else {
        throw new Error('Installation test failed');
      }
    } catch (error) {
      this.log(`❌ Installation failed: ${error.message}`);
      return false;
    }
  }
}

// CLI interface
async function main() {
  const installer = new CloudflaredInstaller();
  const success = await installer.install();
  process.exit(success ? 0 : 1);
}

// Export for programmatic use
module.exports = { CloudflaredInstaller };

// Run if called directly
if (require.main === module) {
  main();
}
