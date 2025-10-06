#!/usr/bin/env node

/**
 * Post-install script to make aglit CLI available in system PATH
 * This runs after the Electron app is installed to set up the CLI
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// Determine the installation directory
function getInstallationPath() {
  // In a packaged Electron app, __dirname will be inside the app bundle
  if (process.resourcesPath) {
    // Running from packaged app
    return path.join(process.resourcesPath, 'app.asar.unpacked');
  } else {
    // Running from development or unpackaged app
    return process.cwd();
  }
}

function resolveCliPath(installPath) {
  const candidates = [];

  if (installPath) {
    candidates.push(
      path.join(installPath, '../cli/bin/aglit.js'),
      path.join(installPath, 'cli/bin/aglit.js'),
      path.join(installPath, '../../cli/bin/aglit.js')
    );
  }

  if (process.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'cli/bin/aglit.js'),
      path.join(process.resourcesPath, '../cli/bin/aglit.js')
    );
  }

  candidates.push(
    path.resolve(__dirname, '../../cli/bin/aglit.js'),
    path.resolve(__dirname, '../../../cli/bin/aglit.js'),
    path.resolve(process.cwd(), 'packages/cli/bin/aglit.js'),
    path.resolve(process.cwd(), 'cli/bin/aglit.js')
  );

  const uniqueCandidates = [...new Set(candidates.map((candidate) => path.normalize(candidate)))];

  for (const candidate of uniqueCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

// Get system binary directory
function getBinDirectory() {
  const platform = os.platform();

  if (platform === 'darwin' || platform === 'linux') {
    // Prefer user-local bin directory and create parent folders if needed
    const userBin = path.join(os.homedir(), '.local', 'bin');

    try {
      if (!fs.existsSync(userBin)) {
        fs.mkdirSync(userBin, { recursive: true });
        console.log(`📂 Created user bin directory: ${userBin}`);
      }
      return userBin;
    } catch (error) {
      console.warn('⚠️  Failed to prepare user-local bin directory, falling back to system bin:', error instanceof Error ? error.message : error);
    }

    // Fallback to /usr/local/bin (may require elevated permissions)
    return '/usr/local/bin';
  } else if (platform === 'win32') {
    // On Windows, use a directory that's typically in PATH
    const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
    return path.join(programFiles, 'Aglit AI', 'bin');
  }

  throw new Error(`Unsupported platform: ${platform}`);
}

// Create symlink or wrapper script
function installCLI() {
  try {
    const installPath = getInstallationPath();
    const cliPath = resolveCliPath(installPath);
    const binDir = getBinDirectory();
    const symlinkPath = path.join(binDir, 'aglit');

    console.log('🔧 Installing Aglit CLI...');
    console.log(`📁 Installation path: ${installPath}`);
    console.log(`🎯 CLI source: ${cliPath}`);
    console.log(`🔗 Target: ${symlinkPath}`);

    // Check if CLI source exists
    if (!cliPath || !fs.existsSync(cliPath)) {
      console.warn(`⚠️  CLI source not found at: ${cliPath}`);
      console.warn('   Skipping CLI installation');
      return;
    }

    // Ensure bin directory exists
    if (!fs.existsSync(binDir)) {
      console.log(`📂 Creating bin directory: ${binDir}`);
      fs.mkdirSync(binDir, { recursive: true });
    }

    // Remove existing symlink/file if it exists (even when broken)
    try {
      const symlinkStats = fs.lstatSync(symlinkPath);
      if (symlinkStats.isSymbolicLink() || symlinkStats.isFile()) {
        console.log(`🗑️  Removing existing CLI: ${symlinkPath}`);
        fs.unlinkSync(symlinkPath);
      }
    } catch (error) {
      if (!(error instanceof Error) || error.code !== 'ENOENT') {
        throw error;
      }
    }

    const platform = os.platform();

    if (platform === 'win32') {
      // On Windows, create a batch file wrapper
      const wrapperContent = `@echo off
"${cliPath}" %*`;
      const wrapperPath = symlinkPath + '.bat';
      fs.writeFileSync(wrapperPath, wrapperContent);
      console.log(`✅ Created CLI wrapper: ${wrapperPath}`);
    } else {
      // On Unix-like systems, create a symlink
      fs.symlinkSync(cliPath, symlinkPath);

      // Make sure the symlink is executable
      fs.chmodSync(symlinkPath, 0o755);
      console.log(`✅ Created CLI symlink: ${symlinkPath}`);
    }

    console.log('🎉 Aglit CLI installed successfully!');
    console.log('💡 You can now use "aglit" command from anywhere in your terminal');
    console.log('📋 Usage: aglit -a <agent-id> -app <application>');

  } catch (error) {
    console.error('❌ Failed to install Aglit CLI:', error.message);
    console.log('📝 You can still use the CLI directly:');
    console.log(`   node "${getInstallationPath()}/cli/bin/aglit.js" -a <agent-id> -app <application>`);
  }
}

// Uninstall CLI (for clean removal)
function uninstallCLI() {
  try {
    const binDir = getBinDirectory();
    const platform = os.platform();
    const symlinkPath = path.join(binDir, platform === 'win32' ? 'aglit.bat' : 'aglit');

    if (fs.existsSync(symlinkPath)) {
      fs.unlinkSync(symlinkPath);
      console.log(`✅ Removed CLI: ${symlinkPath}`);
    }
  } catch (error) {
    console.warn('⚠️  Failed to remove CLI:', error.message);
  }
}

// Main execution
if (require.main === module) {
  const command = process.argv[2];

  if (command === 'uninstall') {
    uninstallCLI();
  } else {
    installCLI();
  }
}

module.exports = { installCLI, uninstallCLI };
