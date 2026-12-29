'use strict';

// Shared by Pipeline eligibility and final runtime packaging. Compiled baseline
// comparison remains mandatory: this classifier is an early conservative guard.
const APPLICATION_ROOTS = [
  'packages/runtime-ui/', 'packages/desktop-app/src/', 'packages/desktop-app/api/src/',
  'packages/desktop-app/electron/', 'packages/types/schema/', 'packages/types/src/',
  'packages/sdk/src/', 'packages/crypto/src/', 'packages/public-api-client/src/',
  'packages/edition-spi/', 'ee/packages/',
  'packages/shared-ui/src/', 'packages/root-workspace/src/', 'packages/default-workspace/src/',
];
// Measured in the 17471 compiled native supervisor/entry closure. These are
// application-looking leaves, but changing them changes retained native bytes.
const RETAINED_ENTRY_INPUTS = new Set([
  'packages/pipeline-app/src/pipeline-controller-activation-recovery.cjs',
  'packages/pipeline-app/src/pipeline-automatic-repair.cjs',
  'packages/desktop-app/api/src/services/core/device-pipeline-agent-adapter.ts',
  'packages/desktop-app/electron/computer-use-application.cjs',
]);
// Separate applications are not desktop runtime dependencies. Their lockfile or
// shared-package changes are still classified below; final controller/publisher
// byte comparison remains mandatory for every runtime archive.
const INDEPENDENT_APPLICATION_ROOTS = [
  'packages/host-app/', 'packages/mobile-app/', 'packages/public-api/', 'packages/web-app/',
];
const NATIVE_FORMAT = /\.(?:swift|c|cc|cpp|cxx|h|hh|hpp|m|mm|rs|plist|entitlements|rc|manifest|asm|s|def|vcxproj|node|exe|dll|dylib|so|a|lib|p12|pfx)$/i;
const IMMUTABLE_BOUNDARY = /(?:^|\/)(?:native|bin)(?:\/|$)|native|runtime-supervisor|runtime-generation-supervisor|runtime-bootstrap|persistent-desktop-publisher|services\/deploy\/|codex-native-preflight/;
const HOST_OR_HELPER = /^packages\/desktop-app\/electron\/customer-(?:host-|setup-|local-|tart-|mac-|windows-|guest-(?:native-|local-owner|restore-|custody))/;
// Closed guest implementation leaves can move into a signed runtime worker.
// This does not admit their native dependencies or bypass final byte-for-byte
// controller/publisher baseline comparison. Until separated from those bundles,
// changed transitive controller bytes still require a native release.
const GUEST_WORKER_IMPLEMENTATION = /^packages\/desktop-app\/electron\/customer-(?:(?:mac|windows)-guest-(?:models|worker)|windows-gemini-inference)\.(?:ts|js)$/;
// These implementation leaves enter the separately bundled guest workers, not
// either native broker. Keep vaults and dispatch/browser contracts conservative.
// Final compiled controller/publisher comparison remains authoritative.
const GUEST_MODEL_PROXY_IMPLEMENTATION = new Set([
  'packages/model-proxy-service/src/server.ts',
  'packages/model-proxy-service/src/glm-fallback.ts',
  'packages/model-proxy-service/src/sanitize-codex-responses.ts',
]);
const HOST_SETUP_UI = /^packages\/desktop-app\/src\/components\/setup\/Customer/;
const NATIVE_CONTRACT = /(?:^|\/)(?:deployment-control|customer-local-setup-contract)[./-]|(?:customer|runtime|deployment|native|helper|publisher)[^/]*\.schema\.json$/i;

function changedSourceNeedsNativeRelease(name) {
  if (typeof name !== 'string' || !name || name.startsWith('/') || name.includes('\\') ||
      name.split('/').some(part => !part || part === '.' || part === '..')) return true;
  if (RETAINED_ENTRY_INPUTS.has(name)) return true;
  // Source/build/packaging configuration can change the shipped native closure.
  if (name === 'package.json' || name === 'pnpm-lock.yaml' || name === 'pnpm-workspace.yaml' ||
      name.startsWith('patches/') || name.startsWith('scripts/install/') ||
      name.startsWith('packages/desktop-app/scripts/') ||
      /^packages\/desktop-app\/electron-builder/.test(name)) return true;
  // Unrelated documentation/operations source does not enter the app payload.
  if (!name.startsWith('packages/')) return false;
  if (INDEPENDENT_APPLICATION_ROOTS.some(root => name.startsWith(root))) return false;
  if (!APPLICATION_ROOTS.some(root => name.startsWith(root)) &&
      !/^packages\/pipeline\/workspaces\/[^/]+\/src\//.test(name) &&
      !GUEST_MODEL_PROXY_IMPLEMENTATION.has(name)) return true;
  return NATIVE_FORMAT.test(name) || IMMUTABLE_BOUNDARY.test(name) ||
    (HOST_OR_HELPER.test(name) && !GUEST_WORKER_IMPLEMENTATION.test(name)) ||
    HOST_SETUP_UI.test(name) || NATIVE_CONTRACT.test(name);
}
function sourceChangesSupportRuntimeRelease(names) {
  return Array.isArray(names) && names.every(name => !changedSourceNeedsNativeRelease(name));
}
// Mac Desktop release-input coverage at an exact source. A changed path the
// release never reads (docs, wiki, other apps' files, README/PRD) is not an
// input at all. Covered paths keep the classification above.
function desktopReleaseInputs(repo, source, platform) {
  const { execFileSync } = require('node:child_process');
  const { releaseInputs, affectsRelease } = require('../../../../scripts/deploy/package-release-inputs.cjs');
  const inputs = releaseInputs('desktop-app', platform, relative => JSON.parse(execFileSync('git', ['show', source + ':' + relative],
    { cwd: repo, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 ** 2 })));
  // packages/cli is covered as a whole; its README is product documentation (Allen, 2026-11-24).
  return name => name !== 'packages/cli/README.md' && !name.startsWith('.aglit/wiki/') &&
    !(platform === 'mac' && nonShippedMacInput(name)) && affectsRelease(inputs, name);
}
const macDesktopReleaseInputs = (repo, source) => desktopReleaseInputs(repo, source, 'mac');
// Staging application lane only (AGLIT_STAGING_APPLICATION_LANE=1, Allen 2026-11-24).
// A signed application update replaces package.json, dist/ and
// dist-electron/{desktop-app,public-api,types}. It keeps the installed
// node_modules, dist-electron/desktop-app/scripts, dist-electron/runtime and
// Resources, and the stable controller/publisher files are compared byte for
// byte at packaging. So a change needs a native release only when it can change
// those retained bytes:
// - a workspace package whose code the baseline keeps in node_modules
//   (dist-electron require()s it at runtime, e.g. runtime-api, crypto, sdk,
//   types) is native: an update cannot replace it
// - other workspace packages and desktop-app's JS roots compile into dist/ or
//   dist-electron/, so only real native artifacts and the retained
//   controller/publisher closure count, not a "native" substring in a name
// - a package.json counts only for packaged fields (dependencies, build config,
//   version, overrides...), not scripts or non-native devDependencies
// - .aglit/ holds pipeline definitions, never copied into the app
// - packages/desktop-app/scripts: only LANE_REPLACED_COMMANDS (verified to write
//   only dist/ or dist-electron/ outside desktop-app/scripts and runtime, to be
//   checks, or to be development-only) are not native. Every other command,
//   including all of scripts/utils/, is a native producer
// - root scripts/ is release tooling, except scripts/install/ and every root
//   script a native producer references (followed through relative requires
//   at the source commit), which can change retained bytes
// Everything else keeps the conservative rules above. Production and the
// native release path never use this.
const NATIVE_TOOLING = /^(?:electron(?:-.*)?|@electron\/.*|@electron-forge\/.*|node-gyp|node-addon-api|prebuild(?:-.*)?|@mapbox\/node-pre-gyp)$/;
// Shipped outside dist-electron or node_modules (Resources, guest/host bundles):
// these keep the conservative rules.
const SHIPPED_ELSEWHERE = new Set(['chrome-extension', 'desktop-app', 'host-app', 'model-proxy-service', 'public-api']);
function laneDefaultNeedsNative(file) {
  if (/^packages\/(?:host-app\/electron|public-api\/company-assets)\//.test(file)) return true;
  if (file.startsWith('packages/')) return changedSourceNeedsNativeRelease(file);
  // nx.json is task-graph and cache configuration; it is never packaged.
  return !(file.startsWith('docs/') || file.startsWith('scripts/staging/') || file === 'AGENTS.md' || file === 'nx.json');
}
// Real native artifacts and the retained supervisor/publisher closure. Unlike
// IMMUTABLE_BOUNDARY this does not match a bare "native" in a JS file name.
const LANE_NATIVE_ARTIFACT = /(?:^|\/)(?:native|prebuilds?)\/|(?:^|\/)binding\.gyp$|runtime-supervisor|runtime-generation-supervisor|runtime-bootstrap|persistent-desktop-publisher|services\/deploy\/|codex-native-preflight/;
// Verified 2026-11-24 against master 3015b66bd7: these write only replaced
// outputs (dist/, dist-electron/desktop-app/{electron,api,standalone}), only
// read, or run only in development. Native producers stay out (run-prebuild,
// deploy, postdeploy, package-commands, write-build-info, before/after-pack,
// sign/notarize, helper/sdk/audio builds, bundle-*, rebuild/sharp,
// patch-gradient-string, sync-*, update-packaged-asar-from-dist).
function nonShippedMacInput(file) {
  // Keep nested Markdown (skills and prompts), unknown scripts and build
  // commands eligible for native checks. Only these standalone checks are inert.
  if (PACKAGE_DOCUMENT.test(file) ||
      file === 'packages/desktop-app/scripts/utils/mac-application-eligibility.test.cjs' ||
      file === 'scripts/deploy/package-build-receipt.test.cjs') return true;
  const command = /^packages\/desktop-app\/scripts\/([^/]+)$/.exec(file)?.[1];
  return DESKTOP_DEV_COMMANDS.has(command);
}
const DESKTOP_DEV_COMMANDS = new Set([
  'run-dev.js', 'run-dev-electron.js', 'run-dev-entry.js', 'run-dev-service.js', 'launch-electron.js',
  'dev-electron-watcher.js', 'dev-managed-device.js', 'dev-user-data.js', 'dev-windows-system-prompt.ts',
  'customer-development-electron.cjs', 'customer-development-entry.cjs', 'customer-development-guest-adapter.cjs',
  'customer-development-source-files.cjs', 'customer-development-startup-diagnostics.cjs',
  'development-build-session.cjs', 'development-generation-fingerprint.cjs', 'prune-dev-generations.js',
  'prepare-dev-electron-dist.js', 'prepare-dev-runtime-emulation.js', 'build-ui-dev.js', 'wait-for-dev-service.js',
  'cleanup-stale-dev-servers.js', 'open-chat-session.js',
  'DEV-ELECTRON.md', 'README-windows-cloudflared-package.md', 'package-release.md', 'deploy.d.ts',
]);
const LANE_REPLACED_COMMANDS = new Set([
  'build-api.js', 'build-electron-main.js', 'build-mcp-stdio-server.js', 'build-ui-bundle.cjs',
  'development-esbuild-context.cjs', 'source-api-esbuild-plugin.cjs',
  'build-runtime-release.cjs', 'package-runtime-release.cjs', 'staging-application-lane.cjs',
  'check-max-lines.js', 'validate-di-container.js', 'validate-dist-assets.js', 'validate-electron-main-bundle.js',
  'smoke-electron-native-deps.js', 'smoke-prod-deps.js', 'verify-packaging-startup.js', 'report-bundle-size.js',
  ...DESKTOP_DEV_COMMANDS,
]);
// Root scripts/ files that native producers reference, followed through their
// relative requires, at an exact source.
// The repository-level Mac package builders name some root scripts by their
// repository path (for example scripts/dev/stage-oauth-proxy.mjs and
// scripts/dev/low-resource-run.js) instead of a relative require.
const ROOT_PACKAGE_BUILDERS = ['scripts/deploy/build-github-package.cjs', 'scripts/deploy/pipeline-host-producer.cjs'];
function nativeProducerRootScripts(repo, source) {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path').posix;
  const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 ** 2, stdio: ['ignore', 'pipe', 'ignore'] });
  const tracked = new Set(git(['ls-tree', '-r', '--name-only', source, '--', 'scripts', 'packages/desktop-app']).split('\n').filter(Boolean));
  const producers = [...tracked].filter(file => /^packages\/desktop-app\/electron-builder[^/]*\.c?js$/.test(file) ||
    file.startsWith('packages/desktop-app/scripts/') && /\.(?:c?js|mjs|ts)$/.test(file) &&
    !(file.split('/').length === 4 && LANE_REPLACED_COMMANDS.has(path.basename(file))));
  const found = new Set(), queue = [...producers], seen = new Set();
  const resolve = (from, ref) => {
    const base = path.normalize(path.join(path.dirname(from), ref));
    return [base, base + '.js', base + '.cjs', base + '.mjs', base + '.json', base + '/index.js'].find(name => tracked.has(name));
  };
  // Root scripts the desktop-app package.json commands run directly (prebuild,
  // build, release). All commands count; a lane or dev command is not worth
  // separating here. An unreadable manifest fails closed.
  const manifestPath = 'packages/desktop-app/package.json';
  const commands = Object.values(JSON.parse(git(['show', source + ':' + manifestPath])).scripts || {});
  for (const command of commands) {
    for (const match of String(command).matchAll(/(?:^|[\s'"=])((?:\.\.\/)+scripts\/[A-Za-z0-9_./-]+)/g)) {
      const target = resolve(manifestPath, match[1]);
      if (!target || !target.startsWith('scripts/')) continue;
      found.add(target);
      if (/\.(?:c?js|mjs)$/.test(target)) queue.push(target);
    }
  }
  for (const builder of ROOT_PACKAGE_BUILDERS) {
    if (!tracked.has(builder)) continue;
    let text;
    try { text = git(['show', source + ':' + builder]); } catch { continue; }
    for (const match of text.matchAll(/['"`](scripts\/[A-Za-z0-9_./-]+)['"`]/g)) {
      const target = tracked.has(match[1]) ? match[1] : undefined;
      if (!target) continue;
      found.add(target);
      if (/\.(?:c?js|mjs)$/.test(target)) queue.push(target);
    }
  }
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    let text;
    try { text = git(['show', source + ':' + file]); } catch { continue; }
    for (const match of text.matchAll(/['"`]((?:\.\.?\/)+[A-Za-z0-9_./-]+)['"`]/g)) {
      const target = resolve(file, match[1]);
      if (!target || !target.startsWith('scripts/')) continue;
      found.add(target);
      if (/\.(?:c?js|mjs)$/.test(target)) queue.push(target);
    }
  }
  return found;
}
const DESKTOP_JS_ROOTS = ['packages/desktop-app/src/', 'packages/desktop-app/api/src/', 'packages/desktop-app/electron/', 'packages/desktop-app/shared/'];
function nativeLeaf(file) {
  return RETAINED_ENTRY_INPUTS.has(file) || NATIVE_FORMAT.test(file) || LANE_NATIVE_ARTIFACT.test(file) ||
    (HOST_OR_HELPER.test(file) && !GUEST_WORKER_IMPLEMENTATION.test(file)) || HOST_SETUP_UI.test(file) || NATIVE_CONTRACT.test(file);
}
function manifestChangeIsNative(before, after) {
  if (before === null || after === null) return true;
  let a, b;
  try { a = JSON.parse(before); b = JSON.parse(after); } catch { return true; }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return true;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[key]) === JSON.stringify(b[key]) || key === 'scripts' || key === 'description') continue;
    if (key !== 'devDependencies') return true;
    const x = a[key] || {}, y = b[key] || {};
    if (typeof x !== 'object' || typeof y !== 'object') return true;
    for (const name of new Set([...Object.keys(x), ...Object.keys(y)]))
      if (x[name] !== y[name] && NATIVE_TOOLING.test(name)) return true;
  }
  return false;
}
// Workspace packages whose code the installed baseline keeps in node_modules
// (app.asar and unpacked). A package holding only package.json and nested
// node_modules (shared-ui) has no retained code.
function retainedWorkspacePackages(baselineRoot) {
  const fs = require('node:fs'), path = require('node:path');
  const names = new Set();
  const asar = path.join(path.dirname(baselineRoot), 'app.asar');
  const fd = fs.openSync(asar, 'r');
  try {
    const prefix = Buffer.alloc(16);
    if (fs.readSync(fd, prefix, 0, 16, 0) !== 16 || prefix.readUInt32LE(0) !== 4) throw Error('Invalid baseline app.asar header');
    const length = prefix.readUInt32LE(12);
    if (length < 2 || length > 64 * 1024 ** 2) throw Error('Invalid baseline app.asar header');
    const header = Buffer.alloc(length);
    if (fs.readSync(fd, header, 0, length, 16) !== length) throw Error('Invalid baseline app.asar header');
    const files = JSON.parse(header.toString('utf8')).files;
    for (const [name, entry] of Object.entries(files?.node_modules?.files?.['@aglit-ai']?.files || {}))
      if (Object.keys(entry.files || {}).some(child => !['package.json', 'node_modules'].includes(child))) names.add(name);
  } finally { fs.closeSync(fd); }
  const unpacked = path.join(baselineRoot, 'node_modules/@aglit-ai');
  if (fs.existsSync(unpacked)) for (const name of fs.readdirSync(unpacked))
    if (fs.readdirSync(path.join(unpacked, name)).some(child => !['package.json', 'node_modules'].includes(child))) names.add(name);
  if (!names.size) throw Error('Baseline retained workspace packages are unreadable');
  return names;
}
// With an overlay-capable baseline, runtime-api and types ship rebuilt in the
// update's own workspace scope. Still native: their dependencies (manifest
// rule), the bundled Python venv requirements, types branding/scripts, and
// native leaves. Types schemas also reach the retained SDK (generated copies);
// the lane build admits them only when its clean SDK build matches the
// installed SDK byte for byte (assertRetainedSdkUnchanged).
const OVERLAY_NATIVE = /^packages\/runtime-api\/python\/[^/]*requirements[^/]*$|^packages\/types\/(?:assets|scripts)\//;
const PACKAGE_DOCUMENT = /^packages\/[^/]+\/(?:README|CHANGELOG)\.md$/;
function stagingLaneNativeInputs({ repo, from, to, baselineRoot }) {
  const { execFileSync } = require('node:child_process');
  if (![from, to].every(value => /^[a-f0-9]{40}$/.test(value || ''))) throw Error('Exact lane sources required');
  const releaseInput = desktopReleaseInputs(repo, to, process.platform === 'win32' ? 'win' : 'mac');
  const retained = retainedWorkspacePackages(baselineRoot);
  const overlay = require('./application-overlay.cjs');
  let overlaySupported;
  let rootProducers;
  const show = (commit, file) => {
    try { return execFileSync('git', ['show', commit + ':' + file], { cwd: repo, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 ** 2, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return null; }
  };
  return file => {
    if (!releaseInput(file) || /(?:^|\/)\.aglit\//.test(file)) return false;
    // A package's own README/CHANGELOG is inert text even where npm keeps it in
    // a retained node_modules copy. Other Markdown (skills, prompts) can be read
    // at runtime and keeps the rules below.
    if (PACKAGE_DOCUMENT.test(file)) return false;
    if (/(?:^|\/)package\.json$/.test(file)) return manifestChangeIsNative(show(from, file), show(to, file));
    if (file.startsWith('scripts/')) {
      if (file.startsWith('scripts/install/')) return true;
      rootProducers ??= nativeProducerRootScripts(repo, to);
      return rootProducers.has(file);
    }
    const command = /^packages\/desktop-app\/scripts\/([^/]+)$/.exec(file)?.[1];
    if (command) return !LANE_REPLACED_COMMANDS.has(command);
    const workspace = /^packages\/([^/]+)\//.exec(file)?.[1];
    if (workspace && retained.has(workspace)) {
      if (!overlay.REBUILT.includes(workspace)) return true;
      overlaySupported ??= process.platform === 'darwin' && overlay.baselineSupportsOverlay(baselineRoot);
      return !overlaySupported || OVERLAY_NATIVE.test(file) || nativeLeaf(file);
    }
    if (file === 'packages/desktop-app/electron-bootstrap.js') return true; // app.asar root, kept by updates
    if (DESKTOP_JS_ROOTS.some(root => file.startsWith(root))) return nativeLeaf(file);
    if (workspace && !SHIPPED_ELSEWHERE.has(workspace)) return nativeLeaf(file);
    return laneDefaultNeedsNative(file);
  };
}
const stagingApplicationLane = () =>
  process.env.AGLIT_STAGING_APPLICATION_LANE === '1' && process.env.AGLIT_DESKTOP_ENVIRONMENT === 'staging';
// Root tooling a Mac Desktop package never contains or runs: developer and
// agent tooling, CI and QA helpers, other platforms (mobile, Windows), site and
// analytics scripts, migrations and docs. Verified 2026-12-16 against dc2150d945:
// no shipped Desktop, host or runtime source references these folders; the few
// files the package build does use (low-resource-run.js, the electron-builder
// scheduler, stage-oauth-proxy.mjs) are found by nativeProducerRootScripts and
// stay native. Desktop API modules that bundle scripts/dev code are rebuilt into
// the replaced JavaScript, so they need an application update, not a package.
const NON_SHIPPED_ROOT = /^(?:docs\/|\.aglit\/wiki\/|scripts\/(?:dev|staging|analytics|diagnostics|docs|git|git-hooks|managed-tasks|migrations|mobile|pipelines|qa|self-host|seo|windows|workspaces)\/|scripts\/dev-desktop-only\.js$|AGENTS\.md$|nx\.json$)/;
// Whether a changed file outside packages/ needs a signed native Mac package.
// Everything not listed above (deploy, install, VM, sync, tools, build, codex,
// patches, icons, root manifests and lockfile) stays native: it is the package
// toolchain or ships in the bundle.
function rootInputNeedsNativePackage(repo, source) {
  let producers;
  return file => {
    if (!NON_SHIPPED_ROOT.test(file)) return true;
    if (!file.startsWith('scripts/')) return false;
    producers ??= nativeProducerRootScripts(repo, source);
    return producers.has(file);
  };
}
module.exports = { changedSourceNeedsNativeRelease, sourceChangesSupportRuntimeRelease, desktopReleaseInputs, macDesktopReleaseInputs,
  stagingLaneNativeInputs, stagingApplicationLane, rootInputNeedsNativePackage };
