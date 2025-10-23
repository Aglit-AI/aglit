#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync, spawnSync } = require('child_process');

const DEFAULT_VERSION = process.env.TERRAFORM_VERSION || '1.8.5';
const INSTALL_DIR = path.resolve(__dirname, '..', '.terraform-bin');
const ZIP_NAME = `terraform_${DEFAULT_VERSION}.zip`;
const ZIP_PATH = path.join(INSTALL_DIR, ZIP_NAME);

function commandExists(command) {
  const checkCommand = process.platform === 'win32' ? 'where' : 'which';
  try {
    const result = spawnSync(checkCommand, [command], { stdio: 'pipe', encoding: 'utf8' });
    if (result.status === 0) {
      const output = result.stdout.trim().split(/\r?\n/)[0];
      if (output) {
        return output;
      }
    }
  } catch (error) {
    // ignore
  }
  return null;
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (error) {
    return false;
  }
}

function validateTerraform(binaryPath) {
  try {
    const result = spawnSync(binaryPath, ['-version'], { stdio: 'ignore' });
    return result.status === 0;
  } catch (error) {
    return false;
  }
}

function resolvePlatformTuple() {
  const platform = process.platform;
  const arch = process.arch;

  let platformSegment;
  if (platform === 'darwin') {
    platformSegment = 'darwin';
  } else if (platform === 'linux') {
    platformSegment = 'linux';
  } else if (platform === 'win32') {
    platformSegment = 'windows';
  } else {
    throw new Error(`Unsupported platform for automatic Terraform install: ${platform}`);
  }

  let archSegment;
  if (arch === 'arm64') {
    archSegment = 'arm64';
  } else if (arch === 'x64') {
    archSegment = 'amd64';
  } else if (arch === 'ia32') {
    archSegment = '386';
  } else {
    throw new Error(`Unsupported architecture for automatic Terraform install: ${arch}`);
  }

  const fileName = `terraform_${DEFAULT_VERSION}_${platformSegment}_${archSegment}.zip`;
  const url = `https://releases.hashicorp.com/terraform/${DEFAULT_VERSION}/${fileName}`;
  const binaryName = platform === 'win32' ? 'terraform.exe' : 'terraform';
  return { url, fileName, binaryName };
}

function downloadFile(url, destination) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destination), { recursive: true });

    const file = fs.createWriteStream(destination);
    const handleResponse = response => {
      if (
        response.statusCode &&
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        response.headers.location
      ) {
        // Follow redirects
        https.get(response.headers.location, handleResponse).on('error', reject);
        return;
      }

      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download Terraform (status ${response.statusCode})`));
        return;
      }

      response.pipe(file);
      file.on('finish', () => {
        file.close(resolve);
      });
    };

    https.get(url, handleResponse).on('error', error => {
      fs.unlink(destination, () => reject(error));
    });
  });
}

function extractZip(zipFile, destination) {
  const unzipCommand = process.platform === 'win32' ? 'tar' : 'unzip';
  if (process.platform === 'win32') {
    // Use tar on Windows (available in Git Bash / recent Windows)
    execFileSync('tar', ['-xf', zipFile, '-C', destination]);
  } else if (commandExists('unzip')) {
    execFileSync('unzip', ['-o', zipFile, '-d', destination], { stdio: 'ignore' });
  } else if (commandExists('tar')) {
    execFileSync('tar', ['-xf', zipFile, '-C', destination]);
  } else {
    throw new Error(
      'Unable to extract Terraform archive automatically. Please install unzip or tar and retry.'
    );
  }
}

async function installTerraform() {
  const { url, fileName, binaryName } = resolvePlatformTuple();

  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  console.log(`📥 Downloading Terraform ${DEFAULT_VERSION} from ${url}`);
  await downloadFile(url, ZIP_PATH);

  console.log(`📦 Extracting Terraform to ${INSTALL_DIR}`);
  extractZip(ZIP_PATH, INSTALL_DIR);

  const binaryPath = path.join(INSTALL_DIR, binaryName);
  if (!isExecutable(binaryPath)) {
    fs.chmodSync(binaryPath, 0o755);
  }

  fs.unlinkSync(ZIP_PATH);
  return binaryPath;
}

async function ensureTerraform() {
  const envBinary = process.env.TERRAFORM_BINARY;
  if (envBinary && fs.existsSync(envBinary) && validateTerraform(envBinary)) {
    return envBinary;
  }

  const systemBinary = commandExists('terraform');
  if (systemBinary && validateTerraform(systemBinary)) {
    return systemBinary;
  }

  const installBinary = path.join(
    INSTALL_DIR,
    process.platform === 'win32' ? 'terraform.exe' : 'terraform'
  );
  if (fs.existsSync(installBinary) && validateTerraform(installBinary)) {
    return installBinary;
  }

  return await installTerraform();
}

module.exports = ensureTerraform;

if (require.main === module) {
  ensureTerraform()
    .then(binary => {
      console.log(binary);
    })
    .catch(error => {
      console.error(`Failed to ensure Terraform: ${error.message}`);
      process.exit(1);
    });
}
