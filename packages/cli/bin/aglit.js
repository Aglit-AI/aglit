#!/usr/bin/env node

// Aglit AI CLI Tool
// Unified command-line interface for agent MCP server management

const path = require('path');
const fs = require('fs');

// Try to use bundled Node.js if available, otherwise use system Node.js
function getNodeExecutablePath() {
  const cwd = process.cwd();
  const bundledNodePath = path.join(cwd, 'dist-electron/runtime', process.platform === 'win32' ? 'node.exe' : 'node');

  try {
    if (fs.existsSync(bundledNodePath)) {
      if (process.platform !== 'win32') {
        fs.accessSync(bundledNodePath, fs.constants.X_OK);
      }
      return bundledNodePath;
    }
  } catch (error) {
    // Fall back to system Node.js
  }

  return process.execPath; // Use current Node.js executable
}

// Ensure we're using the correct Node.js version
const nodeVersion = process.version;
const requiredVersion = 'v22.18.0';

if (nodeVersion !== requiredVersion) {
  console.warn(`⚠️  Warning: Running with Node.js ${nodeVersion}, but project requires ${requiredVersion}`);
  console.warn('   Consider using the bundled Node.js or updating your system Node.js version');
}

// Load and execute the main CLI logic
try {
  const cliPath = path.join(__dirname, '..', 'dist', 'index.js');

  if (!fs.existsSync(cliPath)) {
    console.error('❌ CLI not built. Run "npm run build" in the @aglit-ai/cli package first.');
    console.error('💡 Or run "npm run dev:cli" to start automatic rebuilding.');
    process.exit(1);
  }

  require(cliPath);
} catch (error) {
  console.error('❌ Failed to start Aglit CLI:', error.message);
  console.error('💡 Try running "npm run build:cli" to rebuild the CLI.');
  process.exit(1);
}