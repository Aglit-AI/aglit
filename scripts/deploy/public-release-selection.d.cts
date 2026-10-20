export const PUBLIC_RELEASE_SELECTION_FILE: 'public-release-channel.json';
export function createPublicReleaseSelection(
  packageName: 'host-app' | 'desktop-app',
  launchValue?: string,
  profile?: () => string
): () => string;
