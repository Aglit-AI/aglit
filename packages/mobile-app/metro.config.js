const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

// Metro expects the workspace root by default in monorepos, which causes Expo's
// generated entry file to reference "./packages/mobile-app/index". Force Expo to
// treat the package itself as the Metro root so that entry resolution stays "./index".
if (!process.env.EXPO_NO_METRO_WORKSPACE_ROOT) {
  process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
}

module.exports = (async () => {
  const config = await getDefaultConfig(__dirname);

  // Set the project root correctly
  config.projectRoot = __dirname;

  const packageNodeModules = path.resolve(__dirname, 'node_modules');
  const repoNodeModules = path.resolve(__dirname, '../../node_modules');

  config.resolver.nodeModulesPaths = [packageNodeModules];

  // Don't watch the entire monorepo, just this package. Also include the repo-level node_modules
  // directory when it exists locally (common in monorepos), but skip it on isolated build agents
  // like EAS where dependencies are installed per-package.
  config.watchFolders = [__dirname];
  if (fs.existsSync(repoNodeModules)) {
    config.resolver.nodeModulesPaths.push(repoNodeModules);
    config.watchFolders.push(repoNodeModules);
  }

  const typesSource = path.resolve(__dirname, '../types');
  const typesDist = path.resolve(typesSource, 'dist');
  if (fs.existsSync(typesDist)) {
    config.watchFolders.push(typesDist);
    config.resolver.extraNodeModules = {
      ...(config.resolver.extraNodeModules || {}),
      '@aglit-ai/types': typesDist,
    };
  }

  // Allow connections from physical devices
  config.server = {
    enhanceMiddleware: (middleware) => {
      return (req, res, next) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        return middleware(req, res, next);
      };
    },
  };

  return config;
})();
