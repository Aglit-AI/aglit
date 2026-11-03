import fs from 'node:fs';
import path from 'node:path';
import { runtimeReleasePublicKey } from '../api/src/services/deploy/runtime-release-key';

const { verifyRuntimeDirectory, regularFile, sha, ENTRY } = require('../api/src/services/deploy/runtime-release.cjs');

/** Fixed Computer Use profile selector, independent of operator environment. */
export function loadComputerUseApplication(profile: string) {
  if (!process.argv.includes('--computer-use')) throw Error('Computer Use native shell required');
  const nativeRoot = path.join(process.resourcesPath, 'app.asar.unpacked');
  const baseline = JSON.parse(regularFile(path.join(nativeRoot, 'dist-electron/desktop-app/build-info.json')).toString('utf8'));
  const application = require('./computer-use-application.cjs');
  application.beginApplicationBoot(profile, baseline);
  return application.selectedApplication({
    profile, nativeRoot, baseline, publicKey: runtimeReleasePublicKey,
  });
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
