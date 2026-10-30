import * as fs from 'fs';
import * as path from 'path';

export type DesktopBuildInfo = {
  computerUseControlVersion?: number;
  buildId?: string;
  fingerprint?: string;
  supervisorFingerprint?: string;
  publisherFingerprint?: string | null;
  createdAt?: string;
  gitCommit?: string | null;
  dirty?: boolean;
  runtimeReleaseKeyId?: string;
  runtimeReleaseFeedUrl?: string;
  runtimeGitManifestSha256?: string;
  runtimeMinified?: boolean;
  files?: Array<{
    path: string;
    sha256: string;
    bytes: number;
  }>;
};

export type DesktopBuildInfoSummary = Omit<DesktopBuildInfo, 'files'> & {
  fileCount?: number;
  totalBytes?: number;
};

let cachedBuildInfo: DesktopBuildInfo | null | undefined;

const readJsonFile = (filePath: string): DesktopBuildInfo | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as DesktopBuildInfo) : null;
  } catch {
    return null;
  }
};

export const getDesktopBuildInfo = (): DesktopBuildInfo | null => {
  if (cachedBuildInfo !== undefined) {
    return cachedBuildInfo;
  }

  const explicitPath = process.env.AGLIT_DESKTOP_BUILD_INFO_PATH?.trim();
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    explicitPath || null,
    resourcesPath
      ? path.join(
          resourcesPath,
          'app.asar.unpacked',
          'dist-electron',
          'desktop-app',
          'build-info.json'
        )
      : null,
    resourcesPath
      ? path.join(resourcesPath, 'dist-electron', 'desktop-app', 'build-info.json')
      : null,
    path.resolve(__dirname, '..', '..', 'build-info.json'),
    path.resolve(__dirname, '..', '..', '..', 'dist-electron', 'desktop-app', 'build-info.json'),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    const info = readJsonFile(candidate);
    if (info) {
      cachedBuildInfo = info;
      return info;
    }
  }

  cachedBuildInfo = null;
  return null;
};

/**
 * Constant-size build identity for hot health/readiness paths.
 *
 * The full file manifest is useful for deploy verification, but returning it from a frequently
 * polled health endpoint makes every probe serialize tens of kilobytes and retain the manifest
 * through proxy buffers. Keep detailed manifests on explicit diagnostics/control routes only.
 */
export const getDesktopBuildInfoSummary = (): DesktopBuildInfoSummary | null => {
  const info = getDesktopBuildInfo();
  if (!info) {
    return null;
  }
  const { files, ...identity } = info;
  return {
    ...identity,
    ...(files
      ? {
          fileCount: files.length,
          totalBytes: files.reduce((total, file) => total + (file.bytes || 0), 0),
        }
      : {}),
  };
};
