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

const CLOUDFLARED_VERSION = 'latest';
const INSTALL_DIR = path.join(os.homedir(), '.aglit-ai', 'bin');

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
    return new Promise((resolve) => {
      exec('cloudflared --version', (error, stdout) => {
        if (error) {
          this.debug('cloudflared not found in PATH');
          resolve(false);
        } else {
          this.log(`✅ cloudflared already installed: ${stdout.trim()}`);
          resolve(true);
        }
      });
    });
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
    const shell = process.env.SHELL || '/bin/bash';
    const isZsh = shell.includes('zsh');
    const configFile = isZsh ? '.zshrc' : '.bashrc';
    const configPath = path.join(os.homedir(), configFile);

    const pathEntry = `export PATH="${INSTALL_DIR}:$PATH" # Added by Aglit AI Desktop`;

    try {
      // Check if already in PATH config
      const currentConfig = await fs.promises.readFile(configPath, 'utf-8').catch(() => '');
      if (currentConfig.includes(INSTALL_DIR)) {
        this.log(`✅ PATH already configured in ${configFile}`);
        return;
      }

      // Add to PATH
      await fs.promises.appendFile(configPath, `\n${pathEntry}\n`);
      this.log(`✅ Added to PATH in ${configFile}`);
      this.log(`⚠️  Please restart your terminal or run: source ~/${configFile}`);
    } catch (error) {
      this.log(`⚠️  Could not automatically add to PATH: ${error.message}`);
      this.log(`📝 Manually add this to your ${configFile}:`);
      this.log(`   ${pathEntry}`);
    }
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
