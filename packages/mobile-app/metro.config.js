const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

// Get the monorepo root
const monorepoRoot = path.resolve(__dirname, '../..');
const mobileNodeModules = path.resolve(__dirname, 'node_modules');

const config = getDefaultConfig(__dirname);

// Exclude problematic directories from Metro file watching (Windows symlink/permission issues)
const extraBlockList = [
  /\.venv[^/\\]*[/\\].*/, // Python virtual environments
  /python-venvs[/\\].*/, // Python venvs in desktop-app
  /ios[/\\]Pods[/\\].*/, // iOS CocoaPods
  /release[/\\].*/, // Electron builds
  /\.app[/\\].*/, // macOS app bundles
  /\.framework[/\\].*/, // macOS frameworks
  /\.terraform[/\\].*/, // Terraform providers
  /cdktf\.out[/\\].*/, // CDKTF output
  /darwin_arm64[/\\]?.*/, // macOS binaries
  /darwin_amd64[/\\]?.*/, // macOS binaries
  /node-pty[/\\]build[/\\].*/, // node-pty build artifacts (missing on Windows)
  /dist-electron[/\\].*/, // Electron build outputs
  /dist-dev-electron[/\\].*/, // Electron dev build outputs
  /dist-dev[/\\].*/, // Desktop dev build outputs
  /_electron-tmp[/\\].*/, // Electron temp build directory
  /\.cache[/\\]runtime-emulation[/\\].*/, // Desktop runtime emulation cache
];
// Combine existing blockList with our extra patterns into a single RegExp
const existingBlockList = config.resolver.blockList;
const allPatterns = [...extraBlockList];

// If existing blockList is a RegExp, include its source
if (existingBlockList instanceof RegExp) {
  allPatterns.unshift(existingBlockList);
}

// Create a combined RegExp by joining all pattern sources with alternation
const combinedPattern = allPatterns.map(p => `(${p.source})`).join('|');
config.resolver.blockList = new RegExp(combinedPattern);

// Required for pnpm monorepos - watch workspace packages but avoid root node_modules
config.watchFolders = [path.resolve(monorepoRoot, 'packages')];
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];
config.resolver.disableHierarchicalLookup = true;

// Force Metro to always resolve React from the mobile app's node_modules to
// avoid duplicate React copies from the desktop/web workspaces.
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  react: path.join(mobileNodeModules, 'react'),
  'react-dom': path.join(mobileNodeModules, 'react-dom'),
  '@aglit-ai/public-api-client': path.resolve(
    monorepoRoot,
    'packages/public-api-client/dist/index.js'
  ),
  '@aglit-ai/types': path.resolve(monorepoRoot, 'packages/types/dist/index.js'),
  '@aglit-ai/types/generated/public-api-types': path.resolve(
    monorepoRoot,
    'packages/types/dist/generated/public-api-types.js'
  ),
};

// Enable symlink resolution for pnpm
config.resolver.unstable_enableSymlinks = true;

// Disable package exports for better pnpm compatibility
config.resolver.unstable_enablePackageExports = false;

// Allow connections from physical devices
config.server = {
  enhanceMiddleware: middleware => {
    return (req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      return middleware(req, res, next);
    };
  },
};

module.exports = config;
