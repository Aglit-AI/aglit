'use strict';

// Shared by Pipeline eligibility and final runtime packaging. Compiled baseline
// comparison remains mandatory: this classifier is an early conservative guard.
const APPLICATION_ROOTS = [
  'packages/runtime-ui/', 'packages/desktop-app/src/', 'packages/desktop-app/api/src/',
  'packages/desktop-app/electron/', 'packages/types/schema/', 'packages/types/src/',
  'packages/sdk/src/', 'packages/crypto/src/', 'packages/public-api-client/src/',
  'packages/shared-ui/src/', 'packages/root-workspace/src/', 'packages/default-workspace/src/',
];
// These leaves enter the updateable application/controller worker, not the
// retained native supervisor. Other Pipeline sources stay conservative.
const MUTABLE_PIPELINE_IMPLEMENTATION = new Set([
  'packages/pipeline-app/src/pipeline-controller-activation-recovery.cjs',
  'packages/pipeline-app/src/pipeline-automatic-repair.cjs',
]);
const RUNTIME_SOURCE_POLICY = 'packages/desktop-app/scripts/utils/runtime-source-compatibility.cjs';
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
  // This policy does not enter shipped runtime bytes. The packager still checks
  // every retained controller/publisher byte against the installed baseline.
  if (name === RUNTIME_SOURCE_POLICY) return false;
  // Source/build/packaging configuration can change the shipped native closure.
  if (name === 'package.json' || name === 'pnpm-lock.yaml' || name === 'pnpm-workspace.yaml' ||
      name.startsWith('patches/') || name.startsWith('scripts/install/') ||
      name.startsWith('packages/desktop-app/scripts/') ||
      /^packages\/desktop-app\/electron-builder/.test(name)) return true;
  // Unrelated documentation/operations source does not enter the app payload.
  if (!name.startsWith('packages/')) return false;
  if (INDEPENDENT_APPLICATION_ROOTS.some(root => name.startsWith(root))) return false;
  if (!APPLICATION_ROOTS.some(root => name.startsWith(root)) &&
      !MUTABLE_PIPELINE_IMPLEMENTATION.has(name) &&
      !/^packages\/pipeline\/workspaces\/[^/]+\/src\//.test(name) &&
      !GUEST_MODEL_PROXY_IMPLEMENTATION.has(name)) return true;
  return NATIVE_FORMAT.test(name) || IMMUTABLE_BOUNDARY.test(name) ||
    (HOST_OR_HELPER.test(name) && !GUEST_WORKER_IMPLEMENTATION.test(name)) ||
    HOST_SETUP_UI.test(name) || NATIVE_CONTRACT.test(name);
}
function sourceChangesSupportRuntimeRelease(names) {
  return Array.isArray(names) && names.every(name => !changedSourceNeedsNativeRelease(name));
}
module.exports = { changedSourceNeedsNativeRelease, sourceChangesSupportRuntimeRelease };
