import * as fs from 'fs';
import * as path from 'path';

import type { ToolExecutionContext } from '../tool-provider-types';
import { FileStorageManager } from '../../core/file-storage-manager';

export interface SessionDirectoryInfo {
  sessionPath: string;
  appsDir: string;
  screenshotsDir: string;
  desktopDir: string;
  desktopScreensDir: string;
  latestMetadataPath: string;
  latestIndexPath: string;
}

export interface LatestScreenshotMetadata {
  screenshotPath?: string;
  timestamp?: string;
  appName?: string;
  appId?: string;
  appBundleId?: string;
  windowTitle?: string;
  windowId?: number | string;
  displayId?: number | string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface LatestScreenshotIndex {
  updatedAt?: string;
  windows?: Record<string, LatestScreenshotMetadata>;
  displays?: Record<string, LatestScreenshotMetadata>;
}

const storageManager = new FileStorageManager();

export const resolveSessionDirectories = (
  context?: ToolExecutionContext
): SessionDirectoryInfo | null => {
  const agentId = context?.agentId;
  const sessionId = context?.sessionId;

  if (!agentId || !sessionId) {
    return null;
  }

  const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], {
    ensureDirectory: true,
  });
  const appsDir = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'apps'],
    { ensureDirectory: true }
  );
  const screenshotsDir = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'apps', 'screenshots'],
    { ensureDirectory: true }
  );
  const desktopDir = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'desktop'],
    { ensureDirectory: true }
  );
  const desktopScreensDir = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'desktop', 'screens'],
    { ensureDirectory: true }
  );
  const latestMetadataPath = storageManager.getFullFilePath([
    'agents',
    agentId,
    'sessions',
    sessionId,
    'apps',
    'latest-screenshot.json',
  ]);
  const latestIndexPath = storageManager.getFullFilePath([
    'agents',
    agentId,
    'sessions',
    sessionId,
    'apps',
    'latest-screenshots.json',
  ]);

  return {
    sessionPath,
    appsDir,
    screenshotsDir,
    desktopDir,
    desktopScreensDir,
    latestMetadataPath,
    latestIndexPath,
  };
};

export const ensureDetachedSessionDirectories = (): SessionDirectoryInfo => {
  const baseDir = storageManager.getFullFilePath(
    ['agents', '_shared', 'sessions', 'desktop-tools'],
    { ensureDirectory: true }
  );
  const appsDir = path.join(baseDir, 'apps');
  const screenshotsDir = path.join(appsDir, 'screenshots');
  const desktopDir = path.join(baseDir, 'desktop');
  const desktopScreensDir = path.join(desktopDir, 'screens');
  const latestMetadataPath = path.join(appsDir, 'latest-screenshot.json');
  const latestIndexPath = path.join(appsDir, 'latest-screenshots.json');

  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(screenshotsDir, { recursive: true });
  fs.mkdirSync(desktopScreensDir, { recursive: true });

  return {
    sessionPath: baseDir,
    appsDir,
    screenshotsDir,
    desktopDir,
    desktopScreensDir,
    latestMetadataPath,
    latestIndexPath,
  };
};

export const buildWindowScreenshotKey = (
  appId?: string | null,
  windowId?: number | string | null
): string => {
  const normalizedApp = (appId || 'unknown').toLowerCase();
  const normalizedWindow =
    windowId === undefined || windowId === null ? 'unknown' : String(windowId);
  return `${normalizedApp}::${normalizedWindow}`;
};

export const buildDisplayScreenshotKey = (displayId?: number | string | null): string => {
  return displayId === undefined || displayId === null ? 'unknown' : String(displayId);
};

export const readLatestScreenshotIndex = async (
  dirs: SessionDirectoryInfo
): Promise<LatestScreenshotIndex | null> => {
  try {
    const raw = await fs.promises.readFile(dirs.latestIndexPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as LatestScreenshotIndex;
    }
    return null;
  } catch (error: any) {
    if (error && error.code === 'ENOENT') {
      return null;
    }
    console.warn('⚠️ [SessionDesktopArtifacts] Failed to read latest screenshots index:', error);
    return null;
  }
};

export const writeScreenshotIndexEntry = async (
  dirs: SessionDirectoryInfo,
  metadata: LatestScreenshotMetadata
): Promise<void> => {
  const hasWindowId = metadata.windowId !== undefined && metadata.windowId !== null;
  const hasDisplayId = metadata.displayId !== undefined && metadata.displayId !== null;
  if (!hasWindowId && !hasDisplayId) {
    return;
  }

  const index = (await readLatestScreenshotIndex(dirs)) ?? {
    windows: {},
    displays: {},
  };
  if (!index.windows) {
    index.windows = {};
  }
  if (!index.displays) {
    index.displays = {};
  }

  if (hasWindowId) {
    const key = buildWindowScreenshotKey(metadata.appId ?? metadata.appBundleId, metadata.windowId);
    index.windows[key] = metadata;
  }
  if (hasDisplayId) {
    const key = buildDisplayScreenshotKey(metadata.displayId);
    index.displays[key] = metadata;
  }

  index.updatedAt = new Date().toISOString();

  await fs.promises.writeFile(dirs.latestIndexPath, JSON.stringify(index, null, 2), 'utf8');
};

export const writeLatestScreenshotMetadata = async (
  dirs: SessionDirectoryInfo,
  metadata: LatestScreenshotMetadata
): Promise<void> => {
  await fs.promises.mkdir(dirs.appsDir, { recursive: true });
  await fs.promises.writeFile(
    dirs.latestMetadataPath,
    JSON.stringify(
      {
        ...metadata,
        timestamp: metadata.timestamp ?? new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );
  await writeScreenshotIndexEntry(dirs, metadata);
};

export const readLatestScreenshotMetadata = async (
  dirs: SessionDirectoryInfo
): Promise<LatestScreenshotMetadata | null> => {
  try {
    const raw = await fs.promises.readFile(dirs.latestMetadataPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as LatestScreenshotMetadata;
    }
    return null;
  } catch (error: any) {
    if (error && error.code === 'ENOENT') {
      return null;
    }
    console.warn('⚠️ [SessionDesktopArtifacts] Failed to read latest screenshot metadata:', error);
    return null;
  }
};
