import fs from 'node:fs';
import path from 'node:path';
import { runtimeReleasePublicKey } from '../api/src/services/deploy/runtime-release-key';

const { verifyRuntimeDirectory, holdRuntimeCustody, regularFile } = require('../api/src/services/deploy/runtime-release.cjs');

/** Installed native code resolves selectors only after the existing signed admission. */
export async function loadSignedRuntimeEntry() {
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
  const custody = await holdRuntimeCustody(root, profile);
  try {
    const verified = verifyRuntimeDirectory(root, runtimeReleasePublicKey, baseline, nativeRoot, profile);
    custody.assertCurrent();
    process.once('exit', () => custody.close());
    return { entryPath: verified.entryPath, assertCurrent: () => custody.assertCurrent(), close: () => custody.close() };
  } catch (error) { custody.close(); throw error; }
}
