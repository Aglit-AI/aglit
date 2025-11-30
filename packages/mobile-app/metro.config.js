const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

// Get the monorepo root
const monorepoRoot = path.resolve(__dirname, '../..');

const config = getDefaultConfig(__dirname);

// Required for pnpm monorepos - tell Metro where to find packages
config.watchFolders = [monorepoRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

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
