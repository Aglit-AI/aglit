const path = require('path');
const fs = require('fs');
// Metro serves existing assets; asset builds belong to the assigned build runner.
if (!fs.existsSync(path.join(__dirname, 'on-device-computer/generated/local-ui-documents.ts'))) {
  throw new Error('Prepare native-ui:assets on the mobile build runner before starting Metro.');
}
const { resolveMobileReact } = require('./scripts/mobile-react-resolution');
const { getDefaultConfig } = require('expo/metro-config');

// Get the monorepo root
const monorepoRoot = path.resolve(__dirname, '../..');
const mobileNodeModules = path.resolve(__dirname, 'node_modules');
// Metro must index symlink targets for transitive dependencies in isolated worktrees.
const dependencySearchPaths = [mobileNodeModules, path.resolve(monorepoRoot, 'node_modules')]
  .filter(modulePath => fs.existsSync(modulePath))
  .map(modulePath => fs.realpathSync(modulePath));
// A dependency directory may itself contain a symlinked pnpm store. Metro's
// file map must index that concrete store, not only the directory of links.
const dependencyStoreRoots = Array.from(new Set(dependencySearchPaths
  .map(directory => path.join(directory, '.pnpm'))
  .filter(directory => fs.existsSync(directory))
  .map(directory => fs.realpathSync(directory))));
function resolvePackageRoot(packageName) {
  return fs.realpathSync(
    path.dirname(require.resolve(`${packageName}/package.json`, { paths: [__dirname] }))
  );
}
const reactNativePackageRoot = resolvePackageRoot('react-native');
const expoModulesCorePackageRoot = resolvePackageRoot('expo-modules-core');
// This store dependency is shared at the workspace root.
const sharedStatePackageRoot = resolvePackageRoot('zustand');
const typesPackageRoot = path.resolve(monorepoRoot, 'packages/types');
const generatedTypesRoots = [path.join(typesPackageRoot, 'src/generated')]
  .filter(modulePath => fs.existsSync(modulePath))
  .map(modulePath => fs.realpathSync(modulePath));
const publicApiClientPackageRoot = path.resolve(monorepoRoot, 'packages/public-api-client');
const hostSetupSharedPackageRoot = path.resolve(monorepoRoot, 'packages/host-setup-shared');
const runtimeApiPackageRoot = path.resolve(monorepoRoot, 'packages/runtime-api');
const cryptoPackageRoot = path.resolve(monorepoRoot, 'packages/crypto');
const mobilePackageJson = require('./package.json');
const mobileReact = resolveMobileReact({
  mobileRoot: __dirname,
  expectedVersion: mobilePackageJson.dependencies.react,
});
const mobileDependencyNames = Object.keys({
  ...(mobilePackageJson.dependencies || {}),
  ...(mobilePackageJson.devDependencies || {}),
}).filter(moduleName => !moduleName.startsWith('@aglit-ai/'));
const mobileDependencyModuleMap = Object.fromEntries(
  mobileDependencyNames
    .map(moduleName => {
      try {
        return [moduleName, resolvePackageRoot(moduleName)];
      } catch {
        return null;
      }
    })
    .filter(Boolean)
);
const mobileDependencyEntryMap = Object.fromEntries(
  mobileDependencyNames
    .map(moduleName => {
      try {
        return [moduleName, require.resolve(moduleName, { paths: [__dirname] })];
      } catch {
        return null;
      }
    })
    .filter(Boolean)
);

const config = getDefaultConfig(__dirname);

// Batch builds avoid stale Watchman file maps for generated shared inputs.
// Development retains Expo's default and the existing explicit override.
const useWatchman = require('./scripts/metro-crawler-policy.cjs').metroUseWatchman();
if (useWatchman !== undefined) config.resolver.useWatchman = useWatchman;

config.transformer = {
  ...(config.transformer || {}),
  asyncRequireModulePath: './metro-async-require-physical-ios.js',
};

// Workspace dependency links can point at the device installation. Resolve the
// runtime API's declared implementations from the same source Metro watches.
const runtimeApiEntries = Object.entries(require(path.join(runtimeApiPackageRoot, 'package.json')).exports)
  .filter(([, entry]) => typeof entry.default === 'string')
  .map(([subpath, entry]) => [
    `@aglit-ai/runtime-api/${subpath.slice(2)}`,
    path.resolve(runtimeApiPackageRoot, entry.default),
  ]);

const explicitWorkspaceModuleMap = new Map([
  ...runtimeApiEntries,
  ['node:zlib', path.resolve(__dirname, 'on-device-computer/unsupportedCompression.ts')],
  ['just-bash/browser', path.join(path.dirname(require.resolve('just-bash')), 'browser.js')],
  ...['client/index.js', 'server/index.js', 'inMemory.js', 'types.js'].map(entry => [
    `@modelcontextprotocol/sdk/${entry}`,
    path.resolve(path.dirname(require.resolve('@modelcontextprotocol/sdk/inMemory.js')), '../esm', entry),
  ]),
  ['react', mobileReact.entry],
  ['zustand', require.resolve('zustand', { paths: [__dirname] })],
  ['react-native', path.join(reactNativePackageRoot, 'index.js')],
  ['@aglit-ai/public-api-client', path.resolve(publicApiClientPackageRoot, 'src/index.ts')],
  [
    '@aglit-ai/public-api-client/mobile-remote-session-client',
    path.resolve(publicApiClientPackageRoot, 'src/mobile-remote-session-client.ts'),
  ],
  [
    '@aglit-ai/public-api-client/browser-remote-session-client',
    path.resolve(publicApiClientPackageRoot, 'src/browser-remote-session-client.ts'),
  ],
  ['@aglit-ai/crypto/remote-session', path.resolve(cryptoPackageRoot, 'src/remote-session.ts')],
  [
    '@aglit-ai/crypto/remote-session-client',
    path.resolve(cryptoPackageRoot, 'src/remote-session-client.ts'),
  ],
  [
    '@aglit-ai/crypto/remote-session-crypto',
    path.resolve(cryptoPackageRoot, 'src/remote-session-crypto.ts'),
  ],
  [
    '@aglit-ai/crypto/remote-session-repair',
    path.resolve(cryptoPackageRoot, 'src/remote-session-repair.ts'),
  ],
  [
    '@aglit-ai/crypto/mobile-remote-session-crypto',
    path.resolve(cryptoPackageRoot, 'src/mobile-remote-session-crypto.ts'),
  ],
  [
    '@aglit-ai/crypto/browser-remote-session-encryption',
    path.resolve(cryptoPackageRoot, 'src/browser-remote-session-encryption.ts'),
  ],
  ['@aglit-ai/crypto/request-signing', path.resolve(cryptoPackageRoot, 'src/request-signing.ts')],
  ['@aglit-ai/crypto/device-identity', path.resolve(cryptoPackageRoot, 'src/device-identity.ts')],
  ['@aglit-ai/crypto/remote-device-pairing', path.resolve(cryptoPackageRoot, 'src/remote-device-pairing.ts')],
  ['@aglit-ai/crypto/request-proof', path.resolve(cryptoPackageRoot, 'src/request-proof.ts')],
  ['@aglit-ai/crypto/remote-client-enrollment', path.resolve(cryptoPackageRoot, 'src/remote-client-enrollment.ts')],
  ['@aglit-ai/crypto/remote-channel-binding', path.resolve(cryptoPackageRoot, 'src/remote-channel-binding.ts')],
  ['@aglit-ai/types', path.resolve(typesPackageRoot, 'src/index.ts')],
  ['@aglit-ai/types/managed-message-hints.json', path.resolve(typesPackageRoot, 'src/managed-message-hints.json')],
  ['@aglit-ai/types/pipeline-native-execution', path.resolve(typesPackageRoot, 'src/pipeline-native-execution.ts')],
  ['@aglit-ai/types/generated/runtime-api-types', path.resolve(typesPackageRoot, 'src/generated/runtime-api-types.ts')],
  ['@aglit-ai/types/generated/tool-schemas', path.resolve(typesPackageRoot, 'src/generated/tool-schemas.ts')],
  [
    '@aglit-ai/types/device-metadata-refresh',
    path.resolve(typesPackageRoot, 'src/device-metadata-refresh.ts'),
  ],
  [
    '@aglit-ai/types/generated/public-api-types',
    path.resolve(typesPackageRoot, 'src/generated/public-api-types.ts'),
  ],
]);

// Exclude problematic directories from Metro file watching (Windows symlink/permission issues)
const extraBlockList = [
  /packages[/\\]mobile-app[/\\](?:ios|android)(?:[/\\]|$)/, // Native projects and generated builds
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
  /\.deploy-state[/\\].*/, // Managed deploy state
  /\.deploy-locks[/\\].*/, // Managed deploy locks
  /\.deploy-logs[/\\].*/, // Managed deploy logs
  /packages[/\\]default-workspace[/\\]dist[/\\].*/, // Generated workspace exports
  /packages[/\\]public-api[/\\]remote-access-dist[/\\].*/, // Generated remote web bundle
  /\.wrangler[/\\].*/, // Cloudflare dev/deploy output
  /.*\.tvm(?:\.part|\.chunk)?$/, // Tart VM images/chunks
  /.*\.zip\.parts[/\\].*/, // Chunked archive uploads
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

// Watch only the shared workspace packages this app imports directly.
// This keeps HMR working for shared code without making Metro watch the entire monorepo.
config.watchFolders = Array.from(
  new Set([
    typesPackageRoot,
    ...generatedTypesRoots,
    publicApiClientPackageRoot,
    hostSetupSharedPackageRoot,
    runtimeApiPackageRoot,
    cryptoPackageRoot,
    // The team edition is optional; a core checkout has no ee/ folder.
    ...[path.resolve(monorepoRoot, 'ee/packages/team-mobile')].filter(folder => fs.existsSync(folder)),
    // The native FIDO bridge shares its request validator with the web viewer.
    path.resolve(monorepoRoot, 'packages/desktop-app/shared'),
    ...dependencySearchPaths,
    ...dependencyStoreRoots,
    sharedStatePackageRoot,
    mobileReact.root,
    ...[mobileDependencyModuleMap['react-dom']].filter(Boolean),
    // React Native resolves its polyfills from sibling packages. Index the
    // dependency directory as well when the app uses an isolated worktree.
    path.dirname(reactNativePackageRoot),
    reactNativePackageRoot,
    expoModulesCorePackageRoot,
    // Native WebRTC may be a pnpm/isolated dependency symlink outside this worktree.
    ...[mobileDependencyModuleMap['react-native-webrtc']].filter(Boolean),
  ])
);
const configuredMaxWorkers = Number.parseInt(process.env.AGLIT_METRO_MAX_WORKERS || '', 10);
if (Number.isFinite(configuredMaxWorkers) && configuredMaxWorkers > 0) {
  config.maxWorkers = configuredMaxWorkers;
}
config.resolver.nodeModulesPaths = dependencySearchPaths;
// Isolated pnpm dependencies resolve their own dependencies from sibling links.
config.resolver.disableHierarchicalLookup = false;
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const explicitFilePath = explicitWorkspaceModuleMap.get(moduleName);
  if (explicitFilePath) {
    return {
      type: 'sourceFile',
      filePath: explicitFilePath,
    };
  }

  // Package exports are disabled for pnpm compatibility below. Honor the
  // crypto package's explicit native exports so new shared auth modules do
  // not require another hard-coded Metro alias (or a stale dist build).
  if (moduleName.startsWith('@aglit-ai/crypto/')) {
    const subpath = './' + moduleName.slice('@aglit-ai/crypto/'.length);
    const exports = JSON.parse(fs.readFileSync(path.join(cryptoPackageRoot, 'package.json'), 'utf8')).exports;
    const nativeEntry = exports?.[subpath]?.['react-native'];
    if (typeof nativeEntry === 'string' && nativeEntry.startsWith('./src/')) {
      const filePath = path.resolve(cryptoPackageRoot, nativeEntry);
      if (filePath.startsWith(path.join(cryptoPackageRoot, 'src') + path.sep) && fs.existsSync(filePath)) {
        return { type: 'sourceFile', filePath };
      }
    }
  }

  const mobileDependencyEntryPath = mobileDependencyEntryMap[moduleName];
  if (mobileDependencyEntryPath) {
    return {
      type: 'sourceFile',
      filePath: mobileDependencyEntryPath,
    };
  }

  // Keep React and its subpaths pinned to the mobile graph across workspaces.
  const resolveContext = /^(?:react|react-dom)(?:\/|$)/.test(moduleName)
    ? { ...context, disableHierarchicalLookup: true } : context;
  if (defaultResolveRequest) {
    return defaultResolveRequest(resolveContext, moduleName, platform);
  }

  return context.resolveRequest(resolveContext, moduleName, platform);
};

// Force Metro to always resolve React from the mobile app's node_modules to
// avoid duplicate React copies from the desktop/web workspaces.
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  ...mobileDependencyModuleMap,
  react: mobileReact.root,
  'react-dom': resolvePackageRoot('react-dom'),
  'react-native': reactNativePackageRoot,
  'expo-modules-core': expoModulesCorePackageRoot,
  '@aglit-ai/crypto': cryptoPackageRoot,
  '@aglit-ai/crypto/remote-session': path.resolve(cryptoPackageRoot, 'src/remote-session.ts'),
  '@aglit-ai/crypto/remote-session-client': path.resolve(
    cryptoPackageRoot,
    'src/remote-session-client.ts'
  ),
  '@aglit-ai/crypto/remote-session-crypto': path.resolve(
    cryptoPackageRoot,
    'src/remote-session-crypto.ts'
  ),
  '@aglit-ai/crypto/remote-session-repair': path.resolve(
    cryptoPackageRoot,
    'src/remote-session-repair.ts'
  ),
  '@aglit-ai/crypto/mobile-remote-session-crypto': path.resolve(
    cryptoPackageRoot,
    'src/mobile-remote-session-crypto.ts'
  ),
  '@aglit-ai/crypto/request-signing': path.resolve(cryptoPackageRoot, 'src/request-signing.ts'),
  '@aglit-ai/public-api-client': path.resolve(publicApiClientPackageRoot, 'src/index.ts'),
  '@aglit-ai/public-api-client/mobile-remote-session-client': path.resolve(
    publicApiClientPackageRoot,
    'src/mobile-remote-session-client.ts'
  ),
  '@aglit-ai/types': typesPackageRoot,
  '@aglit-ai/types/generated/public-api-types': path.resolve(
    typesPackageRoot,
    'src/generated/public-api-types.ts'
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

// Public environment values are compiled into modules. Reusing a transform
// from another export can silently send a development client to production.
const publicEnvironment = Object.entries(process.env)
  .filter(([key]) => key.startsWith('EXPO_PUBLIC_'))
  .sort(([left], [right]) => left.localeCompare(right));
config.cacheVersion = `${config.cacheVersion || '1.0'}:${require('node:crypto')
  .createHash('sha256').update(JSON.stringify(publicEnvironment)).digest('hex')}`;

module.exports = config;
