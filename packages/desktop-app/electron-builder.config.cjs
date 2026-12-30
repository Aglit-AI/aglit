require('../../scripts/dev/windows-build-scheduling.cjs').enableWindowsBuildScheduling();
const path = require('path');
const { randomUUID } = require('node:crypto');
const baseConfig = require('./package.json').build || {};
const privateDesktopSigning = process.platform === 'darwin' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app' && Boolean(process.env.AGLIT_MAC_SIGNING_CONTEXT) && (process.env.SKIP_CODE_SIGNING || '').trim() !== '1';
const {
  collectProviderRuntimeDependencyClosure,
} = require('./scripts/utils/provider-runtime-deps');
const EXTERNAL_RUNTIME_PROVIDER_PACKAGES = [
  '@google/gemini-cli',
  '@google/gemini-cli-core',
  '@anthropic-ai/claude-code',
  '@openai/codex',
  '@qwen-code/qwen-code',
  'cloudflared',
];
const EXTERNAL_RUNTIME_VISION_PACKAGES = [
  'onnxruntime-node',
  'onnxruntime-web',
  '@mediapipe/camera_utils',
  '@mediapipe/drawing_utils',
  '@mediapipe/holistic',
];
const NATIVE_IMAGE_RUNTIME_UNPACK_PATTERNS = ['node_modules/sharp/**', 'node_modules/@img/**'];
const EXTERNAL_RUNTIME_TOOL_PACKAGES = [
  ...EXTERNAL_RUNTIME_PROVIDER_PACKAGES,
  ...EXTERNAL_RUNTIME_VISION_PACKAGES,
];
// Bundle runtime tools/python by default. Set to "0" to externalize.
const shouldBundleRuntimeTools = (process.env.AGLIT_BUNDLE_RUNTIME_TOOLS || '').trim() !== '0';
const shouldBundleRuntimePython = (process.env.AGLIT_BUNDLE_RUNTIME_PYTHON || '').trim() !== '0';
const shouldBundleDistModels = (process.env.AGLIT_BUNDLE_DIST_MODELS || '').trim() === '1';

const config = {
  ...baseConfig,
  // Electron resolves Mac helpers from raw CFBundleName, not executableName.
  // Localized names and app.setName retain the visible Mini Computer title.
  productName: process.platform === 'darwin' ? 'Aglit AI' : baseConfig.productName,
  win: {
    ...(baseConfig.win || {}),
    signtoolOptions: {
      ...(baseConfig.win?.signtoolOptions || {}),
    },
  },
};

// The locked Electron npm package ships the official artifact SHA256 map.
// Keep artifact validation while avoiding a redundant upstream manifest fetch.
// force:false also selects electron-builder's supported ElectronGetOptions path.
config.electronDownload = {
  ...(config.electronDownload || {}),
  force: false,
  checksums: require('electron/checksums.json'),
};

const unsignedGithubWindows = ['unsigned-user-accepted', 'unsigned-build-only'].includes(process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY);
if (process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY) {
  const signerNames = ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD',
    'WIN_CERT_SUBJECT', 'WIN_CERT_SHA1',
    'WIN_CERTIFICATE_SUBJECT', 'WIN_CERTIFICATE_SHA1', 'AGLIT_WIN_CERT_SUBJECT', 'AGLIT_WIN_CERT_SHA1',
    'AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT', 'AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT',
    ...require('./scripts/utils/windows-artifact-signing.cjs').ENVIRONMENT_NAMES];
  if (!unsignedGithubWindows || process.platform !== 'win32' || process.arch !== 'x64' ||
      process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app' ||
      process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false' || process.env.SKIP_CODE_SIGNING !== '1' ||
      process.env.AGLIT_FORCE_WIN_SIGN !== '0' || signerNames.some(name => Boolean(process.env[name]))) {
    throw new Error('Explicit isolated unsigned Windows desktop release required');
  }
  config.forceCodeSigning = false;
  config.win.signAndEditExecutable = false;
  config.win.signtoolOptions = {};
}

// Public Mac Desktop releases ship the signed ZIP the CLI installs; no DMG.
// Host and Store releases retain their separate release policies.
if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  config.mac = { ...config.mac, target: config.mac.target.filter(target => target.target !== 'dmg') };
  config.dmg = { ...(config.dmg || {}), sign: true };
  if (process.platform === 'darwin') {
    // The canonical CLI publisher hashes the completed DMG and writes updater
    // metadata afterward. Do not emit a pre-stapling DMG blockmap/hash here;
    // the ZIP and its required blockmap retain their normal builder path.
    config.dmg.writeUpdateInfo = false;
    const previousArtifactHook = config.artifactBuildCompleted;
    config.artifactBuildCompleted = async event => {
      if (previousArtifactHook) {
        const loaded = typeof previousArtifactHook === 'function' ? previousArtifactHook :
          require(path.resolve(__dirname, previousArtifactHook));
        await (loaded.default || loaded)(event);
      }
      if (path.extname(event.file) === '.dmg') {
        await require('./scripts/notarize.js').notarizeDmg(event.file);
      }
    };
  }
  const source = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' }).trim();
  const version = require('../../scripts/deploy/package-release-version.cjs').packageVersion(path.resolve(__dirname, '../..'), 'desktop-app', source, require('../../scripts/deploy/package-release-version.cjs').continuousSource(source));
  if (process.env.AGLIT_PACKAGE_RELEASE_VERSION !== version) throw new Error('Missing helper-resolved desktop release version');
  config.extraMetadata = { ...(config.extraMetadata || {}), author: 'Aglit AI', version };
}

// Factory qualification has a separate signed build entry. Keep its source and
// compiled directory out of ordinary customer/managed application file graphs.
if (!Array.isArray(config.files)) config.files = [];
// Workspace dependencies can retain Pipeline data beside their compiled code.
// Runtime identity-bound configuration is installed separately into the profile;
// no normal desktop/customer-guest package may copy these build-machine inputs.
for (const pattern of [
  '!**/managed-device-data.json',
  '!**/managed-device-registry.json',
  '!**/team-device-roster.json',
  '!**/hosted-sites.json',
  '!**/generated-enterprise-workspaces.json',
  '!**/registered-device-catalog.json',
  '!**/managed-vm-images.json',
  '!**/enterprise-workspaces{,/**}',
  '!**/workspaces/enterprise{,/**}',
  '!**/company-assets{,/**}',
  '!**/workspace-config{,s}.json',
  '!**/workspace-settings.json',
  '!**/team-config{,s}.json',
  '!**/team-settings.json',
  '!**/company-config{,s}.json',
]) {
  if (!config.files.includes(pattern)) config.files.push(pattern);
}
if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  if (process.platform === 'win32' && process.arch === 'x64' && shouldBundleRuntimeTools) {
    // The prepared npm bin already contains the pinned native Claude executable.
    const firstMapping = config.files.findIndex(entry => typeof entry !== 'string');
    config.files.splice(firstMapping < 0 ? config.files.length : firstMapping, 0,
      '!**/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe');
  }
  // Compiler caches and employee-bound control-plane schema inputs are not
  // customer runtime resources. Keep the generated client and tool schemas.
  for (const pattern of [
    // Failed compiler staging remains diagnostic evidence, never runtime output.
    '!dist-electron/desktop-app/_electron-tmp-*{,/**}',
    '!dist-electron/desktop-app/_control-plane-tmp-*{,/**}',
    '!**/*.tsbuildinfo',
    '!**/schema/public-api.openapi.yaml',
    '!**/schema/pipeline-native-recovery-job.schema.json',
    '!**/schema/pipeline-native-recovery.openapi.json',
  ]) {
    if (!config.files.includes(pattern)) config.files.push(pattern);
  }
}
const qualificationExclusion = '!**/customer-factory-qualification/**';
if (!config.files.includes(qualificationExclusion)) config.files.push(qualificationExclusion);
if ((config.extraResources || []).some(resource => resource?.to === 'customer-mac-factory-qualification.json')) {
  throw new Error('Factory qualification input cannot be a normal application resource');
}

// Every shared customer/managed bundle copies the same prepared extension.
// beforePack materializes this fresh task snapshot; afterPack verifies its exact
// receipt and resources before signing. Never modify the tracked source manifest.
const chromeResources = (config.extraResources || []).filter(entry => entry?.to === 'chrome-extension');
if (chromeResources.length !== 1 || chromeResources[0].from !== '../chrome-extension') {
  throw new Error('One canonical shared Chrome extension resource mapping is required');
}
const chromeStage = path.join(__dirname, '.cache', 'shared-chrome-extension', `stage-${randomUUID()}`);
config.extraResources = config.extraResources.map(entry => entry === chromeResources[0]
  ? { ...entry, from: chromeStage, filter: ['**/*'] } : entry);

if (
  (process.env.SKIP_CODE_SIGNING || '').trim() === '1' ||
  ((process.env.CSC_IDENTITY_AUTO_DISCOVERY || '').trim().toLowerCase() === 'false' && !privateDesktopSigning)
) {
  config.mac = {
    ...(baseConfig.mac || {}),
    identity: null,
  };
  console.log('[electron-builder] Code signing disabled for this package step');
}

const useManagedPlainFiles = (process.env.AGLIT_MANAGED_PLAIN_FILES || '').trim() === '1';
if (useManagedPlainFiles) {
  config.asar = false;
  console.log('[electron-builder] Managed plain-file mode enabled (asar disabled)');
}

const rootNodeModulesPath = path.resolve(__dirname, '..', '..', 'node_modules');
if (shouldBundleRuntimeTools) {
  try {
    const providerClosure = collectProviderRuntimeDependencyClosure({
      nodeModulesRoot: rootNodeModulesPath,
    });
    if (providerClosure.missing.length > 0) {
      console.warn(
        `[electron-builder] Provider dependency closure has missing packages: ${providerClosure.missing.join(', ')}`
      );
    }

    const providerUnpackPatterns = providerClosure.packages.map(
      packageName => `node_modules/${packageName}/**`
    );
    const requiredUnpackPatterns = [
      ...providerUnpackPatterns,
      ...NATIVE_IMAGE_RUNTIME_UNPACK_PATTERNS,
    ];

    if (!Array.isArray(config.asarUnpack)) {
      config.asarUnpack = [];
    }

    for (const pattern of requiredUnpackPatterns) {
      if (!config.asarUnpack.includes(pattern)) {
        config.asarUnpack.push(pattern);
      }
    }

    console.log(
      `[electron-builder] Added ${requiredUnpackPatterns.length} runtime packages to asarUnpack`
    );
  } catch (error) {
    console.warn(
      `[electron-builder] Failed to calculate provider runtime dependency closure: ${error.message}`
    );
  }
} else {
  if (!Array.isArray(config.files)) {
    config.files = [];
  }
  for (const packageName of EXTERNAL_RUNTIME_TOOL_PACKAGES) {
    const directExcludePattern = `!node_modules/${packageName}/**`;
    if (!config.files.includes(directExcludePattern)) {
      config.files.push(directExcludePattern);
    }

    // pnpm store path for scoped packages: @scope/name -> @scope+name@x.y.z/node_modules/@scope/name/**
    const pnpmName = packageName.replace(/\//g, '+');
    const pnpmExcludePattern = `!node_modules/.pnpm/${pnpmName}@*/node_modules/${packageName}/**`;
    if (!config.files.includes(pnpmExcludePattern)) {
      config.files.push(pnpmExcludePattern);
    }

    // Defensive pattern when pnpm attaches peer suffixes in store directory names.
    const pnpmWildcardPattern = `!node_modules/.pnpm/**/node_modules/${packageName}/**`;
    if (!config.files.includes(pnpmWildcardPattern)) {
      config.files.push(pnpmWildcardPattern);
    }

    // Extra defensive glob to catch nested or rewritten node_modules layouts.
    const deepExcludePattern = `!**/node_modules/${packageName}/**`;
    if (!config.files.includes(deepExcludePattern)) {
      config.files.push(deepExcludePattern);
    }
  }

  if (Array.isArray(config.asarUnpack)) {
    config.asarUnpack = config.asarUnpack.filter(pattern => {
      const normalizedPattern = String(pattern || '').replace(/\\/g, '/');
      return !EXTERNAL_RUNTIME_TOOL_PACKAGES.some(packageName => {
        const packagePrefix = `node_modules/${packageName}/`;
        return (
          normalizedPattern === `node_modules/${packageName}/**` ||
          normalizedPattern.startsWith(packagePrefix)
        );
      });
    });
  }

  console.log(
    `[electron-builder] Runtime tools externalized (${EXTERNAL_RUNTIME_TOOL_PACKAGES.length} package roots excluded)`
  );
}

if (!Array.isArray(config.files)) {
  config.files = [];
}

// Workspace dependencies resolve from compiled dist at runtime. Exclude their
// source before ASAR creation: post-pack stripping cannot remove archive entries.
// Keep third-party source and compiled declaration files intact.
for (const pattern of [
  '!**/node_modules/@aglit-ai/*/src/**',
  '!**/node_modules/@aglit-ai/types/scripts/generate-branding-assets.js',
  // Published tsd fixture, not the package main (index.js) or type entry (index.d.ts).
  '!**/node_modules/@ffmpeg-installer/ffmpeg/types/index.test-d.ts',
  '!**/node_modules/@aglit-ai/sdk/{model-spi,provider-spi}/typescript/src/**',
  // Private original-device hosting source is not part of the public SDK/runtime.
  '!**/node_modules/@aglit-ai/sdk/examples/deliverance-site{,/**}',
  // Build-time generator is published beside runtime scripts, outside src/.
  '!**/node_modules/@aglit-ai/root-workspace/scripts/sync-generated-shared-runtime.ts',
]) {
  if (!config.files.includes(pattern)) config.files.push(pattern);
}

// Keep dependency exclusions in the initial string filter set. electron-builder
// normalizes and merges later root sets before earlier sets, so adding exclusions
// after a resource mapping can put them before node_modules/** and re-include files.
// These payloads cannot execute on macOS; retain all target-native dependencies.
if (process.platform === 'darwin') {
  config.files.push(
    // The Node SDK entry uses dist/ and its bundled schemas. Language-package
    // sources and build/publishing commands are not desktop runtime inputs.
    '!**/node_modules/@aglit-ai/sdk/{scripts,ruby}{,/**}',
    '!**/node_modules/gl/deps/linux{,-arm64}/**',
    '!**/node_modules/**/prebuilds/{linux,linuxmusl,win32}-*.node',
    '!**/node_modules/**/vendor/ripgrep/*-linux/**',
    '!**/node_modules/@img/sharp-{linux,linuxmusl,win32}-*/**',
    '!**/node_modules/@img/sharp-libvips-{linux,linuxmusl,win32}-*/**'
  );
}

// Apply before any resource mappings, including when an older warm dependency
// tree still contains the removed provider or a previous runtime-script copy.
config.files.push(
  '!**/node_modules/@github/copilot{,-*}/**',
  '!dist-electron/desktop-app/scripts/vendor/@ffmpeg-installer/**',
  '!**/node_modules/cytoscape-fcose/demo/**'
);
if (process.platform === 'win32') {
  // Native loaders need the compiled .node/DLL payload, not the compiler's
  // projects, object files or logs containing this build machine's paths.
  // Keep these in the initial file set, before the resource mappings below.
  for (const packageName of ['@hurdlegroup/robotjs', 'gl']) {
    config.files.push(
      `!**/node_modules/${packageName}/build/Release/obj{,/**}`,
      `!**/node_modules/${packageName}/build/**/*.{iobj,ipdb,obj,pdb,ilk,exp,lib,sln,gypi,tlog,lastbuildstate,vcxproj,vcxproj.filters,vcxproj.user}`,
      `!**/node_modules/${packageName}/build/**/{Makefile,*.mk}`
    );
  }
}
if (process.platform !== 'win32') {
  config.files.push('!dist-electron/desktop-app/native/**/*.exe',
    '!dist-electron/desktop-app/native/**/*.dll',
    '!**/node_modules/**/onnxruntime-node/bin/napi-v3/win32/**');
}
if (process.platform !== 'darwin') {
  config.files.push('!**/node_modules/**/onnxruntime-node/bin/napi-v3/darwin/**');
}
if (process.platform !== 'linux') {
  config.files.push('!**/node_modules/**/onnxruntime-node/bin/napi-v3/linux/**');
}

// The inlined root-workspace module eagerly reads this Markdown resource next
// to main.js. A separate file set preserves it despite the general *.md exclusion.
const { rootSkillRuntimeResources } = require('./scripts/utils/root-skill-runtime-resources.cjs');
for (const relativePath of rootSkillRuntimeResources) {
  const resourceDirectory = `dist-electron/desktop-app/electron/${path.posix.dirname(relativePath)}`;
  config.files.push({
    from: resourceDirectory,
    to: resourceDirectory,
    filter: [path.posix.basename(relativePath)],
  });
}

// API instruction resources are part of the compiled build manifest. Preserve
// them through the general Markdown exclusion, just like root skill resources.
config.files.push({
  from: 'dist-electron/desktop-app/api',
  to: 'dist-electron/desktop-app/api',
  filter: ['**/*.md'],
});

// The managed supervisor verifies a candidate bundle before replacing the
// canonical app. Keep the generated identity manifest explicit: broad
// directory globs can omit root-level files when electron-builder merges
// object entries and negated runtime patterns.
const managedBuildIdentityPattern = 'dist-electron/desktop-app/build-info.json';
if (!config.files.includes(managedBuildIdentityPattern)) {
  config.files.push(managedBuildIdentityPattern);
}
if (!Array.isArray(config.asarUnpack)) {
  config.asarUnpack = [];
}
if (!config.asarUnpack.includes(managedBuildIdentityPattern)) {
  config.asarUnpack.push(managedBuildIdentityPattern);
}

// Native managed Windows cold installs verify and launch the complete compiled
// runtime on disk, including the API used by standalone Node helpers.
if (process.platform === 'win32' && !config.asarUnpack.includes('dist-electron/desktop-app/**')) {
  config.asarUnpack.push('dist-electron/desktop-app/**');
}

// The checkout worker starts through Node's worker_threads loader.
const checkoutWorkerPattern = 'dist-electron/desktop-app/electron/dev-swarm-checkout-worker.js';
if (!config.asarUnpack.includes(checkoutWorkerPattern)) config.asarUnpack.push(checkoutWorkerPattern);

// The storage backend also runs from the standalone MCP/Node runtime, which cannot read files
// through Electron's virtual app.asar filesystem. Keep its worker on the real filesystem so both
// Electron main and candidate-generation MCP verification resolve the same packaged artifact.
const sqliteStorageWorkerPatterns = [
  'dist-electron/desktop-app/api/src/services/core/*.cjs',
];
for (const pattern of sqliteStorageWorkerPatterns) {
  if (!config.asarUnpack.includes(pattern)) {
    config.asarUnpack.push(pattern);
  }
}

// Native tools and managed rollout probes launch standalone Node. Keep the SDK,
// shared runtime contracts, and HTTP transport outside Electron's virtual app.asar.
for (const pattern of [
  'node_modules/@aglit-ai/sdk/**',
  'node_modules/@aglit-ai/types/**',
  'node_modules/undici/**',
  'node_modules/ws/**',
]) {
  if (!config.asarUnpack.includes(pattern)) config.asarUnpack.push(pattern);
}

// Resolve the optional Windows transport from measured npm files. Ship only
// runtime sources and licenses, excluding fixtures, examples and native builds.
if (process.platform === 'win32') {
  require('./scripts/utils/windows-ssh-runtime.cjs').addWindowsSshRuntime(config, __dirname);
}

// The storage worker runs on standalone Node, which cannot read JS helpers from
// app.asar. Keep `bindings` next to unpacked better-sqlite3 so older packaged
// copies that still `require('bindings')` can load the native addon.
const sqliteBindingsUnpackPatterns = [
  'node_modules/bindings/**',
  'node_modules/file-uri-to-path/**',
];
for (const pattern of sqliteBindingsUnpackPatterns) {
  if (!config.asarUnpack.includes(pattern)) {
    config.asarUnpack.push(pattern);
  }
}

const desktopDistSourceOverride = (process.env.AGLIT_DESKTOP_DIST_SOURCE || '').trim();
if (desktopDistSourceOverride) {
  const resolvedDesktopDistSource = path.isAbsolute(desktopDistSourceOverride)
    ? desktopDistSourceOverride
    : path.resolve(__dirname, desktopDistSourceOverride);
  config.files = config.files.filter(pattern => {
    if (typeof pattern !== 'string') {
      return true;
    }
    return pattern !== 'dist/**' && pattern !== 'dist/**/*';
  });
  config.files.push({
    from: resolvedDesktopDistSource,
    to: 'dist',
    filter: ['**/*'],
  });
  console.log(`[electron-builder] Using desktop dist snapshot: ${resolvedDesktopDistSource}`);
}

const requiredRuntimeKeepPatterns = [];
for (const pattern of requiredRuntimeKeepPatterns) {
  if (!config.files.includes(pattern)) {
    config.files.push(pattern);
  }
}

if (!shouldBundleRuntimePython && Array.isArray(config.extraResources)) {
  config.extraResources = config.extraResources.map(entry => {
    const from = typeof entry?.from === 'string' ? entry.from : '';
    if (from === 'resources/python-venvs') {
      return {
        ...entry,
        filter: ['**/manifest.json'],
      };
    }
    return entry;
  });
  console.log(
    '[electron-builder] Runtime Python archives externalized (keeping python-venvs manifest + bundled standalone Python)'
  );
}

// Provision model dependencies on the user's computer from pinned public
// packages. Windows retains its independently proved public Python runtime;
// macOS provisions Python too instead of copying a build-machine runtime cache.
if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  config.extraResources = (config.extraResources || []).filter(entry => ![
    'resources/python-venvs', ...(process.platform === 'darwin' ? ['resources/python-standalone-packaged'] : []),
  ].includes(typeof entry?.from === 'string' ? entry.from : ''));
}
config.extraResources = [...(config.extraResources || []), {
  from: path.resolve(__dirname, '../runtime-api/python/requirements.txt'),
  to: 'model-python-requirements.txt',
}, ...['electron', 'react'].map(name => ({
  from: require.resolve(name + '/package.json').replace(/package\.json$/, 'LICENSE'),
  to: 'licenses/' + name + '/LICENSE',
})), {
  from: path.join(path.dirname(require.resolve('electron/package.json')), 'dist', 'LICENSES.chromium.html'),
  to: 'licenses/electron/LICENSES.chromium.html',
}];

if (!shouldBundleDistModels) {
  if (!Array.isArray(config.files)) {
    config.files = [];
  }
  const distModelExcludes = ['!dist/models/**'];
  for (const pattern of distModelExcludes) {
    if (!config.files.includes(pattern)) {
      config.files.push(pattern);
    }
  }
  console.log('[electron-builder] dist/models externalized (runtime models archive expected)');
}

if (Array.isArray(config.asarUnpack)) {
  if (!config.asarUnpack.includes('dist-electron/desktop-app/native/**')) {
    config.asarUnpack = [...config.asarUnpack, 'dist-electron/desktop-app/native/**'];
  }
}

if (Array.isArray(config.files) && process.platform === 'win32') {
  config.files = config.files.filter(
    pattern => pattern !== '!node_modules/**/onnxruntime-node/bin/napi-v3/win32/**'
  );
  config.files = config.files.filter(pattern => pattern !== '!node_modules/**/vendor/*-win32-*/**');
  config.files = config.files.filter(
    pattern => pattern !== '!node_modules/**/vendor/*-pc-windows-*/**'
  );
  config.files = config.files.filter(
    pattern => pattern !== '!node_modules/**/vendor/ripgrep/*-win32/**'
  );
  config.files = config.files.filter(
    pattern => pattern !== '!node_modules/**/prebuilds/win32-*/**'
  );
}

// PNPM's dependency collector can omit the beforePack-installed binary from
// the dependency archive. Carry it explicitly in the native installer resources.
if (process.platform === 'win32') {
  config.extraResources = [...(config.extraResources || []), {
    from: path.join(__dirname, 'node_modules', 'cloudflared', 'bin', 'cloudflared.exe'),
    to: 'app.asar.unpacked/node_modules/cloudflared/bin/cloudflared.exe',
  }];
}
if (process.platform === 'darwin') {
  config.extraResources = [...(config.extraResources || []), {
    from: path.join(__dirname, 'node_modules', 'cloudflared', 'bin', 'cloudflared'),
    to: 'app.asar.unpacked/node_modules/cloudflared/bin/cloudflared',
  }];
}

const releaseDirOverride = (process.env.AGLIT_RELEASE_DIR || '').trim();
if (releaseDirOverride) {
  const resolved = path.isAbsolute(releaseDirOverride)
    ? releaseDirOverride
    : path.resolve(__dirname, '..', '..', releaseDirOverride);
  config.directories = {
    ...(config.directories || {}),
    output: resolved,
  };
  console.log(`[electron-builder] Using output dir override: ${resolved}`);
}

// Windows certificate-store signing
const winCertSubject =
  process.env.WIN_CERT_SUBJECT ||
  process.env.WIN_CERTIFICATE_SUBJECT ||
  process.env.AGLIT_WIN_CERT_SUBJECT;
const winCertSha1 =
  process.env.WIN_CERT_SHA1 ||
  process.env.WIN_CERTIFICATE_SHA1 ||
  process.env.AGLIT_WIN_CERT_SHA1;

if (winCertSubject) {
  config.win.signtoolOptions.certificateSubjectName = winCertSubject;
}

if (winCertSha1) {
  config.win.signtoolOptions.certificateSha1 = winCertSha1;
}

if (process.platform === 'win32' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  const resources = require('../../scripts/deploy/customer-windows-desktop-resources.cjs').publicWindowsDesktopResources(path.resolve(__dirname, '../..'), config);
  if (config.beforePack !== './scripts/before-pack.js' || config.afterPack !== './scripts/after-pack.js') throw Error('Canonical Windows Desktop packaging hooks required');
  const before = require('./scripts/before-pack.js'), after = require('./scripts/after-pack.js');
  config.extraResources = resources.extraResources;
  config.beforePack = async context => { resources.verifyInputs(); await before(context); resources.verifyInputs(); };
  config.afterPack = async context => { resources.verifyInputs(); await after(context); resources.verifyCopied(context); resources.verifyInputs(); };
}


for (const platform of ['mac','win','linux']) {
  const file = platform === 'win' ? 'aglit-wireguard.exe' : 'aglit-wireguard';
  config[platform] = {...config[platform], extraResources:[
    ...(config[platform]?.extraResources || []),
    {from:'.build/wireguard/${arch}/'+file,to:'wireguard/'+file},
  ]};
}

config.mac = { ...config.mac, extraResources: [...(config.mac?.extraResources || []),
  { from: '../cli/src', to: 'project-smb/client', filter: [
    'project-mount-worker.cjs', 'control.cjs', 'ssh.cjs', 'ssh-proxy.cjs', 'smb-project-mount.cjs', 'smb-project-login.exp',
  ] },
  { from: '.build/project-smb/${arch}/project-smb', to: 'project-smb/project-smb' },
] };

// Public ARM64 builds use the same native target closure as the guest archive.
// These Intel-only inputs are never loaded by the ARM64 runtime. Keep exclusions
// in the first string set; later file mappings normalize ahead of that set.
if (process.platform === 'darwin' && process.arch === 'arm64' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  const unusedTargetRoots = [
    'node_modules/onnxruntime-node/bin/napi-v3/darwin/x64',
    'node_modules/@qwen-code/qwen-code/vendor/ripgrep/x64-darwin',
  ];
  const firstMapping = config.files.findIndex(entry => typeof entry !== 'string');
  config.files.splice(firstMapping < 0 ? config.files.length : firstMapping, 0,
    ...unusedTargetRoots.map(root => '!**/' + root + '{,/**}'));
  // The archive-only config already prepares this exact slice itself.
  const archiveOnly = /^customer-native-guest-[a-f0-9-]+$/.test(path.basename(config.directories?.output || ''));
  const fsevents = archiveOnly ? null : require('./scripts/utils/public-mac-arm64-fsevents.cjs').prepare(__dirname);
  if (fsevents) {
    const first = config.files.findIndex(entry => typeof entry !== 'string');
    config.files.splice(first < 0 ? config.files.length : first, 0, '!**/node_modules/fsevents{,/**}');
    config.files.push(fsevents.mapping);
    if (config.beforePack !== './scripts/before-pack.js') throw Error('Canonical Mac Desktop input hook required');
    const before = require('./scripts/before-pack.js');
    config.beforePack = async context => { fsevents.verify(); await before(context); fsevents.verify(); };
  }
  if (config.afterPack !== './scripts/after-pack.js') throw Error('Canonical Mac Desktop packaging hook required');
  const after = require('./scripts/after-pack.js');
  config.afterPack = async context => {
    fsevents?.verify();
    await after(context);
    const fs = require('node:fs');
    const resources = path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents/Resources');
    require('./scripts/utils/mac-cloudflared-package.cjs').assertBinary(
      path.join(resources, 'app.asar.unpacked/node_modules/cloudflared/bin/cloudflared'));
    const asar = require('@electron/asar');
    fsevents?.verifyCopied(resources, asar);
    const entries = asar.listPackage(path.join(resources, 'app.asar'));
    for (const root of unusedTargetRoots) {
      if (fs.existsSync(path.join(resources, 'app.asar.unpacked', root)) || entries.some(entry => {
        const name = entry.replace(/^\/+/, '');
        return name === root || name.startsWith(root + '/');
      })) throw Error('Non-target native dependency was packaged');
    }
  };
}

const buildDevVmHarness = process.env.AGLIT_PACKAGE_DESKTOP_VM_DEV_HARNESS === '1';
if (buildDevVmHarness && (!process.env.AGLIT_DESKTOP_MAC_VM_RUNTIME_BUILD || process.env.AGLIT_GITHUB_RELEASE === '1')) {
  throw new Error('Desktop VM development harness requires a native VM runtime and cannot be built as a release');
}
if (process.env.AGLIT_DESKTOP_MAC_VM_RUNTIME_BUILD) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || config.appId !== 'ai.aglit.desktop' ||
      process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app') throw Error('Native ARM64 Desktop VM package required');
  const source = require('node:child_process').execFileSync('/usr/bin/git',
    ['-C', path.resolve(__dirname, '../..'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const runtime = require('../../scripts/deploy/build-mac-store-runtime.cjs').admitDesktop(process.env.AGLIT_DESKTOP_MAC_VM_RUNTIME_BUILD, source);
  const macVmSigning = require('./scripts/utils/desktop-mac-vm-signing.cjs');
  if (buildDevVmHarness) {
    config.extraMetadata = { ...config.extraMetadata, aglitDesktopVmDevHarness: 1 };
    config.mac.target = ['dir'];
    config.publish = null;
  }
  process.once('exit', runtime.close);
  if (runtime.manifest.version !== process.env.AGLIT_PACKAGE_RELEASE_VERSION) throw Error('Original Desktop package version required');
  const cli = require('../../scripts/deploy/prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(path.resolve(__dirname, '../..'),{desktop:true,packagedTree:true});
  const {createDesktopMacCliBootstrap,desktopCliTreeName}=require('../host-setup-shared/src/contracts/desktop-mac-cli-bootstrap.cjs');
  const fs = require('node:fs');
  const cliDescriptor = fs.readFileSync(cli.manifest);
  const verifyCli = directory => {
    if (!cli.verifiedResource(path.basename(cli.archive), createDesktopMacCliBootstrap(path.join(directory, desktopCliTreeName)).archive) ||
        !fs.readFileSync(path.join(directory, path.basename(cli.manifest))).equals(cliDescriptor))
      throw Error('Original Desktop VM CLI bootstrap required');
  };
  config.mac.extraResources.push(...runtime.resources, ...cli.resources);
  const previousIgnore = config.mac.signIgnore;
  config.mac.signIgnore = [...(previousIgnore == null ? [] : [].concat(previousIgnore)),
    '/Contents/Resources/customer-vendor-bootstrap$'];
  const hook = value => {
    const loaded = typeof value === 'function' ? value : require(path.resolve(__dirname, value));
    const callable = typeof loaded === 'function' ? loaded : loaded?.default;
    if (typeof callable !== 'function') throw Error('Callable canonical Mac packaging hook required');
    return callable;
  };
  const before = hook(config.beforePack), after = hook(config.afterPack), signed = hook(config.afterSign);
  const bundle = context => path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app');
  const resources = context => path.join(bundle(context), 'Contents/Resources');
  config.beforePack = async context => {
    if (context.electronPlatformName !== 'darwin' || context.arch !== 3) throw Error('Native ARM64 Desktop VM package required');
    runtime.verify();
    await before(context);
    runtime.verify();
  };
  config.afterPack = async context => {
    await after(context);
    const directory = resources(context);
    // ExtraResources filters out directories named node_modules. This
    // separately qualified tree includes npm's complete public dependency tree.
    fs.cpSync(cli.packagedTree, path.join(directory, desktopCliTreeName),
      { recursive: true, force: false, errorOnExist: true });
    runtime.verifyCopied(directory);
    verifyCli(directory);
  };
  config.afterSign = async context => {
    await signed(context);
    runtime.verifyCopied(resources(context));
    verifyCli(resources(context));
    macVmSigning.verify(bundle(context), context.packager.appInfo.id);
  };
}

// Azure Artifact Signing for signed Windows builds: electron-builder's own
// pass plus an afterSign pass over every PE file. It runs inside the pinned
// resource verifiers below, which then admit only Authenticode-only changes.
const windowsArtifactSigning = process.platform === 'win32' && !process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY &&
  require('./scripts/utils/windows-artifact-signing.cjs').configure(config, __dirname);
if (process.platform === 'win32' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app' &&
    !process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY && !windowsArtifactSigning && !winCertSubject && !winCertSha1) {
  throw new Error('Signed Windows Desktop release needs Artifact Signing settings or a certificate-store signer');
}

if (['darwin','win32'].includes(process.platform) && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  const oauth = require('./scripts/utils/customer-oauth-proxy-resources.cjs').admitOAuthProxyResources(process.env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY);
  process.once('exit', oauth.close);
  config.extraResources = [...(config.extraResources || []), ...oauth.extraResources];
  const hook = value => {
    if(value===undefined&&process.platform==='win32')return async()=>{};
    const loaded = typeof value === 'function' ? value : require(path.resolve(__dirname, value));
    const callable = typeof loaded === 'function' ? loaded : loaded?.default;
    if (typeof callable !== 'function') throw Error('Callable canonical Mac packaging hook required');
    return callable;
  };
  const before = hook(config.beforePack), after = hook(config.afterPack), signed = hook(config.afterSign);
  const resources = context => process.platform==='win32'?path.join(context.appOutDir,'resources'):path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents/Resources');
  config.beforePack = async context => { oauth.verifyInputs(); await before(context); oauth.verifyInputs(); };
  config.afterPack = async context => { oauth.verifyInputs(); await after(context); oauth.verifyCopied(resources(context)); };
  config.afterSign = async context => { oauth.verifyCopied(resources(context), true); await signed(context); oauth.verifyCopied(resources(context), true); };
}

if (process.env.AGLIT_DESKTOP_WINDOWS_VM_BUILD) {
  if ((!windowsArtifactSigning && !unsignedGithubWindows) || process.platform !== 'win32' || process.arch !== 'x64' ||
      process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app' ||
      config.asar !== true || config.disableAsarIntegrity) throw Error('Standalone Windows Desktop VM package required');
  const repo = path.resolve(__dirname, '../..');
  const source = require('node:child_process').execFileSync('git', ['-C',repo,'rev-parse','HEAD'],
    {encoding:'utf8',windowsHide:true}).trim();
  const vm = require('../../scripts/deploy/build-desktop-windows-vm.cjs').admit(process.env.AGLIT_DESKTOP_WINDOWS_VM_BUILD,source);
  config.extraResources.push(...vm.resources);
  const before=config.beforePack, after=config.afterPack;
  const resources=context=>path.join(context.appOutDir,'resources');
  config.beforePack=async context=>{vm.verifyInputs();await before(context);};
  config.afterPack=async context=>{
    await after(context);
    if (windowsArtifactSigning) vm.verifyCopied(resources(context),false);
    else vm.verifyCopiedResources(resources(context),false);
  };
  if (windowsArtifactSigning) {
    config.files.push(vm.manifest);
    config.electronFuses = {...config.electronFuses,enableEmbeddedAsarIntegrityValidation:true,onlyLoadAppFromAsar:true};
    const signed=config.afterSign;
    config.afterSign=async context=>{
      await signed(context);
      const builderRoot=path.dirname(require.resolve('electron-builder'));
      const signingRoot=path.dirname(require.resolve('app-builder-lib',{paths:[builderRoot]}));
      const {getCurrentFuseWire,FuseV1Options}=require(require.resolve('@electron/fuses',{paths:[signingRoot]}));
      const enabled=Buffer.from('1')[0];
      const executable=path.join(context.appOutDir,context.packager.appInfo.productFilename+'.exe');
      const fuses=await getCurrentFuseWire(executable);
      if(fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]!==enabled ||
          fuses[FuseV1Options.OnlyLoadAppFromAsar]!==enabled) throw Error('Original Desktop ASAR integrity fuses required');
      vm.verifyCopied(resources(context),true);
    };
  }
}

require('./scripts/utils/codex-computer-use-bundle.cjs').configure(config, __dirname);
require('./scripts/utils/open-computer-use-bundle.cjs').configure(config, __dirname);

// Run after every signing pass and before the installer or ZIP is produced.
if (process.platform === 'win32') {
  const signed = config.afterSign;
  config.afterSign = async context => {
    await signed(context);
    if (context.electronPlatformName === 'win32') {
      require('./scripts/utils/windows-system-prompt-resource.cjs')
        .verifyWindowsSystemPromptResource(path.join(context.appOutDir, 'resources'));
    }
  };
}

if (privateDesktopSigning) {
  const scoped = require('../../scripts/deploy/macos-signing-keychain.cjs').signingEnvironment();
  const hook = require.resolve('./scripts/utils/macos-signing-hook.cjs');
  const existing = config.mac?.sign;
  if (existing && (typeof existing !== 'string' || ![hook, require.resolve('./scripts/sign-mac.js')].includes(path.resolve(__dirname, existing)))) throw new Error('Conflicting Desktop native signing hook');
  config.mac = { ...(config.mac || baseConfig.mac || {}), sign: hook, identity: scoped.CSC_NAME.replace('Developer ID Application: ', '') };
}
if (process.platform === 'win32' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
  const { startStage } = require('../../scripts/deploy/build-stage.cjs');
  const start = stage => {
    const finish = startStage('desktop-windows', stage);
    return status => {
      try { finish(status); } catch { /* Keep packaging outcomes independent of timing writes. */ }
    };
  };
  const materialization = new Map();
  const before = config.beforePack, after = config.afterPack;
  const measure = async (stage, hook, context) => {
    const finish = start(stage);
    let status = 'failed';
    try {
      await hook(context);
      status = 'succeeded';
    } finally {
      finish(status);
    }
  };
  config.beforePack = async context => {
    await measure('before-pack', before, context);
    materialization.set(context.appOutDir, start('asar-materialization'));
  };
  config.afterPack = async context => {
    materialization.get(context.appOutDir)?.('succeeded');
    materialization.delete(context.appOutDir);
    await measure('after-pack', after, context);
  };
  if (!config.artifactBuildStarted && !config.artifactBuildCompleted) {
    const artifacts = new Map();
    config.artifactBuildStarted = ({ targetPresentableName, file }) => {
      if (['zip', 'nsis'].includes(targetPresentableName) && !artifacts.has(file)) {
        artifacts.set(file, start(targetPresentableName));
      }
    };
    config.artifactBuildCompleted = ({ file }) => {
      artifacts.get(file)?.('succeeded');
      artifacts.delete(file);
    };
  }
}
module.exports = config;
