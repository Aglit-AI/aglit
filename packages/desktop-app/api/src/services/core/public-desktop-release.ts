import { createPublicReleaseSelection } from '../../../../../../scripts/deploy/public-release-selection.cjs';
import { PathManager } from '../../utils/path-manager';
import { npmDesktopRelease } from './npm-desktop-release';
export { downloadPublicDesktopRelease } from './npm-desktop-release';
const contract = require('../../../../../../scripts/deploy/npm-runtime-contract.cjs');
const selectedRepository = createPublicReleaseSelection(
  'desktop-app', process.env.AGLIT_PUBLIC_RELEASE_URL, () => PathManager.getUserDataPath()
);
export function desktopReleaseRepository(): string { return selectedRepository(); }
export async function publicDesktopRelease(platform: 'mac' | 'win') {
  const channel = desktopReleaseRepository().endsWith('-canary') ? 'canary' : 'stable';
  return npmDesktopRelease(platform, contract.runtimeTag(platform, channel));
}
