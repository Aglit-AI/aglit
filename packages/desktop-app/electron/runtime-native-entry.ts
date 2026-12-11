import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { runtimeReleasePublicKey } from '../api/src/services/deploy/runtime-release-key';

const { verifyRuntimeDirectory, regularFile, sha, ENTRY } = require('../api/src/services/deploy/runtime-release.cjs');

// The CLI and publisher require a native migration that includes this loader.
const windowsStagingMarker = 'aglit-windows-staging-application-v1';
export function windowsStagingApplicationVersion(baseline: {runtimeReleaseKeyId?: string}) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !runtimeReleasePublicKey ||
      require('../shared/desktop-environment.cjs').packagedDescriptor()?.environment !== 'staging') return 0;
  const der = require('node:crypto').createPublicKey(runtimeReleasePublicKey).export({type: 'spki', format: 'der'});
  return sha(der) === baseline.runtimeReleaseKeyId ? 1 : 0;
}

// Electron's main entry must run before ready. Acquire the same Windows handle
// custody as the generation supervisor without starting a second Electron app.
if (!isMainThread && workerData?.kind === windowsStagingMarker) {
  const signal = new Int32Array(workerData.signal);
  require('../api/src/services/deploy/runtime-release-windows-custody.cjs').hold(
    workerData.root, workerData.profile, () => parentPort?.postMessage('custody-lost')
  ).then((held: {close(): void}) => {
    parentPort!.once('close', () => held.close());
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }).catch(() => {
    Atomics.store(signal, 0, -1);
    Atomics.notify(signal, 0);
  });
}
function retainWindowsApplication(root: string, profile: string) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(__filename, { workerData: {kind: windowsStagingMarker, root, profile, signal: signal.buffer} });
  // Once the verified entry is running, loss of its original native file and
  // directory handles must stop this process before it can switch generations.
  worker.on('message', () => process.exit(1));
  worker.on('error', () => process.exit(1));
  worker.on('exit', () => process.exit(1));
  Atomics.wait(signal, 0, 0, 30_000);
  if (Atomics.load(signal, 0) !== 1) {
    void worker.terminate();
    throw Error('Cannot retain private Windows application custody');
  }
  worker.unref();
}

/** Fixed Computer Use profile selector, independent of operator environment. */
export function loadComputerUseApplication(profile: string) {
  if (!process.argv.includes('--computer-use')) throw Error('Computer Use native shell required');
  const nativeRoot = path.join(process.resourcesPath, 'app.asar.unpacked');
  const baseline = JSON.parse(regularFile(path.join(nativeRoot, 'dist-electron/desktop-app/build-info.json')).toString('utf8'));
  const application = require('./computer-use-application.cjs');
  const staging = process.platform === 'win32' && require('../shared/desktop-environment.cjs').packagedDescriptor()?.environment === 'staging';
  if (staging && !windowsStagingApplicationVersion(baseline)) return null;
  application.beginApplicationBoot(profile, baseline);
  const selection = application.readSelection(profile);
  if (staging && selection?.nativeFingerprint === baseline.fingerprint)
    retainWindowsApplication(path.join(profile, 'deploy', 'runtime-releases', selection.release), profile);
  return application.selectedApplication({
    profile, nativeRoot, baseline, publicKey: runtimeReleasePublicKey,
  }, selection);
}

/** Installed native code resolves selectors only after the existing signed admission. */
export function loadSignedRuntimeEntry() {
  if (process.platform !== 'win32' || process.env.AGLIT_SUPERVISED_GENERATION !== '1' ||
      process.env.AGLIT_PRODUCTION_RUNTIME_RELEASE !== '1' || !runtimeReleasePublicKey)
    throw Error('Supervised signed runtime required');
  const root = process.env.AGLIT_RUNTIME_ROOT;
  const profile = process.env.AGLIT_USER_DATA_PATH;
  if (!root || !profile || !path.isAbsolute(root) || !path.isAbsolute(profile) ||
      fs.realpathSync(profile) !== profile || !/^[a-f0-9]{64}$/.test(path.basename(root)) ||
      ![path.join(profile, 'deploy', 'runtime-releases'), path.join(profile, 'deploy', 'runtime-github', 'releases')].includes(path.dirname(root)))
    throw Error('Original private signed runtime selector required');
  // Neither a downloaded key nor a runtime-selected build-info path is authoritative.
  const nativeRoot = path.join(process.resourcesPath, 'app.asar.unpacked');
  const baseline = JSON.parse(regularFile(path.join(nativeRoot, 'dist-electron', 'desktop-app', 'build-info.json')).toString('utf8'));
  // The original supervisor retains native tree custody for this child's lifetime.
  // Reverify synchronously so Electron cannot become ready before main configures it.
  const verified = verifyRuntimeDirectory(root, runtimeReleasePublicKey, baseline, nativeRoot, profile);
  const entry = verified.manifest.files.find((file: { path: string }) => file.path === ENTRY);
  const bytes = regularFile(verified.entryPath);
  if (!entry || bytes.length !== entry.bytes || sha(bytes) !== entry.sha256)
    throw Error('Signed runtime entry changed before compilation');
  return { entryPath: verified.entryPath, bytes };
}
