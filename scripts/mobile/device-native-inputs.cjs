const { execFileSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

// Both physical-device development and store builds need the same native harness.
function prepareDeviceNativeInputs(root, options = {}) {
  const args = [
    path.join(root, 'scripts/mobile/release-native-inputs.py'),
    '--cache-root', path.join(os.homedir(), '.aglit-ai/pipelines/mobile-native-ios'),
    '--consumer-pid', String(process.pid),
  ];
  if (options.reuseCompletedComponents) args.push('--reuse-completed-components', options.reuseCompletedComponents);
  if (options.reuseClosedCodexBuild) args.push('--reuse-closed-codex-build', options.reuseClosedCodexBuild);
  // Match the producer's bounded three-hour component limit for cold builds.
  const output = execFileSync('/usr/bin/python3', args, { cwd: root, encoding: 'utf8', timeout: 3 * 60 * 60 * 1000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  const manifest = JSON.parse(output);
  const names = new Set(['AGLIT_MOBILE_CODEX_LDFLAGS', 'AGLIT_MOBILE_CODEX_SWIFT_FLAGS',
    'AGLIT_MOBILE_VITRE_LDFLAGS', 'AGLIT_MOBILE_VITRE_SWIFT_FLAGS',
    'AGLIT_MOBILE_PROXY_LDFLAGS', 'AGLIT_MOBILE_PROXY_SWIFT_FLAGS', 'FRAMEWORK_SEARCH_PATHS']);
  if (!Array.isArray(manifest.xcodebuildArgs) || manifest.xcodebuildArgs.length !== names.size ||
      manifest.xcodebuildArgs.some(arg => typeof arg !== 'string' || /[\r\n\0]/.test(arg) ||
        !names.delete(arg.slice(0, arg.indexOf('=')))) || names.size) {
    throw new Error('Complete device-native library build settings required');
  }
  return manifest.xcodebuildArgs;
}

module.exports = { prepareDeviceNativeInputs };
