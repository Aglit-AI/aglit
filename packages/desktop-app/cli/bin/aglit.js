#!/usr/bin/env node

// Aglit AI CLI Tool
// Unified command-line interface for agent MCP server management

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');

// Architecture Note: Node.js Version Consistency
// ==============================================
// The CLI automatically uses the bundled Electron node (located at dist-electron/runtime/node)
// to ensure compatibility with native modules built for Electron.
//
// This ensures:
// - CLI and Electron app use the same Node version (v22.18.0, MODULE_VERSION 127)
// - No version mismatches between CLI and packaged app

// Removed re-exec logic - just use whatever Node the user has

function resolveWorkspaceRoot(startDir) {
  let currentDir = startDir;
  while (currentDir && currentDir !== path.dirname(currentDir)) {
    try {
      const hasPackages = fs.existsSync(path.join(currentDir, 'packages'));
      const hasPackageJson = fs.existsSync(path.join(currentDir, 'package.json'));
      if (hasPackages && hasPackageJson) {
        return currentDir;
      }
    } catch {
      // Ignore file system errors and continue walking up
    }
    currentDir = path.dirname(currentDir);
  }
  return null;
}

// Prefer the monorepo root when the CLI is executed from the workspace
const scriptWorkspaceRoot = resolveWorkspaceRoot(path.resolve(__dirname, '..', '..'));
const installBasePath = path.join(os.homedir(), '.aglit-ai');
const configPath = path.join(installBasePath, 'config.json');

let configuredWorkspacePath = null;
if (fs.existsSync(configPath)) {
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (
      config &&
      typeof config.workspacePath === 'string' &&
      config.workspacePath.trim().length > 0
    ) {
      configuredWorkspacePath = config.workspacePath.trim();
    }
  } catch (error) {
    console.warn('⚠️ [Aglit CLI] Failed to read config.json:', error.message);
  }
}

if (!process.env.AGLIT_AI_PATH) {
  if (scriptWorkspaceRoot) {
    process.env.AGLIT_AI_PATH = scriptWorkspaceRoot;
  } else if (configuredWorkspacePath) {
    process.env.AGLIT_AI_PATH = configuredWorkspacePath;
  } else {
    process.env.AGLIT_AI_PATH = installBasePath;
  }
}

// Ensure Node can resolve workspace-scoped packages when running from the installed CLI
const Module = require('module');
const extraModulePaths = [];
const workspaceRoot = process.env.AGLIT_AI_PATH;

if (workspaceRoot) {
  // FORCE: Add Electron app node_modules FIRST to use properly compiled native modules
  const electronAppNodeModules = path.join(workspaceRoot, 'packages', 'desktop-app', 'node_modules');
  if (fs.existsSync(electronAppNodeModules)) {
    extraModulePaths.push(electronAppNodeModules);
  }
  
  // Add CLI package node_modules
  extraModulePaths.push(path.join(workspaceRoot, 'packages', 'cli', 'node_modules'));
  // Then workspace root node_modules (lower priority now)
  extraModulePaths.push(path.join(workspaceRoot, 'node_modules'));
  const workspaceParent = path.dirname(workspaceRoot);
  extraModulePaths.push(path.join(workspaceRoot, 'packages'));
  extraModulePaths.push(path.join(workspaceParent, 'node_modules'));
  extraModulePaths.push(path.join(installBasePath, 'node_modules'));
}

const existingNodePath = process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : [];
for (const candidate of extraModulePaths) {
  if (!candidate || !fs.existsSync(candidate)) {
    continue;
  }
  if (!existingNodePath.includes(candidate)) {
    existingNodePath.push(candidate);
  }
}

if (existingNodePath.length > 0) {
  process.env.NODE_PATH = existingNodePath.join(path.delimiter);
  Module._initPaths();
}

// Default to development mode when running from source (keeps path detection consistent)
if (scriptWorkspaceRoot && !process.env.NODE_ENV) {
  process.env.NODE_ENV = 'development';
}

// Use system node when in Electron context for spawning processes
function getNodeExecutablePath() {
  // Check if we're running inside Electron
  if (process.execPath.includes('Electron.app')) {
    // We're in Electron - use system node for spawning since Electron executable can't be used as node
    try {
      const { execSync } = require('child_process');
      const systemNodePath = execSync('which node', { encoding: 'utf8' }).trim();
      return systemNodePath;
    } catch (error) {
      return 'node';
    }
  }

  // Not in Electron - use current process path
  return process.execPath;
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
