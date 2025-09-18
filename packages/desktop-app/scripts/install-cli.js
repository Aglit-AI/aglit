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

// Get system binary directory
function getBinDirectory() {
  const platform = os.platform();

  if (platform === 'darwin' || platform === 'linux') {
    // Try user-local bin directory first
    const userBin = path.join(os.homedir(), '.local', 'bin');
    if (fs.existsSync(path.dirname(userBin))) {
      // Create .local/bin if it doesn't exist
      if (!fs.existsSync(userBin)) {
        fs.mkdirSync(userBin, { recursive: true });
      }
      return userBin;
    }

    // Fallback to /usr/local/bin (requires sudo)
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
    const cliPath = path.join(installPath, 'cli', 'bin', 'aglit.js');
    const binDir = getBinDirectory();
    const symlinkPath = path.join(binDir, 'aglit');

    console.log('🔧 Installing Aglit CLI...');
    console.log(`📁 Installation path: ${installPath}`);
    console.log(`🎯 CLI source: ${cliPath}`);
    console.log(`🔗 Target: ${symlinkPath}`);

    // Check if CLI source exists
    if (!fs.existsSync(cliPath)) {
      console.warn(`⚠️  CLI source not found at: ${cliPath}`);
      console.warn('   Skipping CLI installation');
      return;
    }

    // Ensure bin directory exists
    if (!fs.existsSync(binDir)) {
      console.log(`📂 Creating bin directory: ${binDir}`);
      fs.mkdirSync(binDir, { recursive: true });
    }

    // Remove existing symlink/file if it exists
    if (fs.existsSync(symlinkPath)) {
      console.log(`🗑️  Removing existing CLI: ${symlinkPath}`);
      fs.unlinkSync(symlinkPath);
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