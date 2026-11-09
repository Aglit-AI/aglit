const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

/** A verified retained export owns its bytes independently of the build-cache lease. */
function prepareRetainedDeviceNativeInputs(nativeInputRoot, { bundle, bundleSha256 }) {
  const args = [path.join(__dirname, 'retained-device-native-inputs.py'), '--bundle', bundle,
    '--bundle-sha256', bundleSha256, '--native-input-root', nativeInputRoot,
    '--consumer-pid', String(process.pid)];
  const proof = JSON.parse(execFileSync('/usr/bin/python3', args, {
    encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
  }));
  const names = new Set(['AGLIT_MOBILE_CODEX_LDFLAGS', 'AGLIT_MOBILE_CODEX_SWIFT_FLAGS',
    'AGLIT_MOBILE_VITRE_LDFLAGS', 'AGLIT_MOBILE_VITRE_SWIFT_FLAGS',
    'AGLIT_MOBILE_PROXY_LDFLAGS', 'AGLIT_MOBILE_PROXY_SWIFT_FLAGS', 'FRAMEWORK_SEARCH_PATHS']);
  if (proof.validatedOnly !== false || proof.globalCacheMutated !== false || proof.cohortRelabeled !== false ||
      !Array.isArray(proof.xcodebuildArgs) || proof.xcodebuildArgs.length !== names.size ||
      proof.xcodebuildArgs.some(value => typeof value !== 'string' || value.indexOf('=') <= 0 || /[\r\n\0]/.test(value) ||
        !names.delete(value.slice(0, value.indexOf('=')))) || names.size) throw Error('Complete retained native settings required');
  const pin = proof.consumerPinPath, expectedDirectory = path.join(fs.realpathSync(bundle), 'consumers');
  if (path.dirname(pin) !== expectedDirectory || fs.realpathSync(expectedDirectory) !== expectedDirectory ||
      !new RegExp('^' + process.pid + '-[a-f0-9]{32}\\.json$').test(path.basename(pin))) throw Error('Original retained consumer pin required');
  const before = fs.lstatSync(pin);
  const digest = () => crypto.createHash('sha256').update(fs.readFileSync(pin)).digest('hex');
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() ||
      before.mode & 0o077 || digest() !== proof.consumerPinSha256) throw Error('Retained consumer pin changed');
  let closed = false;
  return { xcodebuildArgs: proof.xcodebuildArgs, proof, close() {
    if (closed) return;
    const value = fs.lstatSync(pin);
    if (!value.isFile() || value.isSymbolicLink() || value.nlink !== 1 || value.uid !== process.getuid() ||
        value.dev !== before.dev || value.ino !== before.ino || value.mode & 0o077 ||
        digest() !== proof.consumerPinSha256) throw Error('Original retained consumer pin preserved');
    fs.unlinkSync(pin); closed = true;
  } };
}
module.exports = { prepareRetainedDeviceNativeInputs };
