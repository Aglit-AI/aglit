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

  config.resolver.nodeModulesPaths = [
    path.resolve(__dirname, 'node_modules'),
    path.resolve(__dirname, '../../node_modules'),
  ];

  // Don't watch the entire monorepo, just this package
  config.watchFolders = [
    __dirname,
    path.resolve(__dirname, '../../node_modules'),
  ];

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
