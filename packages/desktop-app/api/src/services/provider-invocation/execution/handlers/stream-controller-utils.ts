import * as fs from 'fs';
import { fileURLToPath } from 'url';

import { FileStorageManager } from '../../../core/file-storage-manager';

export const resolveDesktopMediaLocalPath = (
  storageManager: FileStorageManager,
  agentId: string,
  sessionId: string,
  media: Record<string, unknown> | null | undefined
): string | null => {
  if (!media || typeof media !== 'object') {
    return null;
  }

  const metadata =
    media.metadata && typeof media.metadata === 'object'
      ? (media.metadata as Record<string, unknown>)
      : null;

  const localPath = metadata && typeof metadata.localPath === 'string' ? metadata.localPath : null;
  if (localPath && fs.existsSync(localPath)) {
    return localPath;
  }

  const candidatePaths: (string | undefined)[] = [];

  if (typeof media.path === 'string') {
    candidatePaths.push(media.path);
  }
  if (metadata && typeof metadata.sessionAssetUri === 'string') {
    candidatePaths.push(metadata.sessionAssetUri as string);
  }

  for (const candidate of candidatePaths) {
    if (!candidate) {
      continue;
    }
    if (candidate.startsWith('file://')) {
      try {
        const hostPath = fileURLToPath(candidate);
        if (fs.existsSync(hostPath)) {
          return hostPath;
        }
      } catch {
        // ignore conversion errors
      }
      continue;
    }

    if (candidate.startsWith('aglit-session://')) {
      const relative = candidate.replace('aglit-session://', '');
      const segments = relative.split('/').filter(Boolean);
      const fullPath = storageManager.getFullFilePath(segments, { ensureParent: false });
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
      continue;
    }
  }

  const fallbackPath = storageManager.getFullFilePath(
    ['agents', agentId, 'sessions', sessionId, 'recordings', 'desktop-last-frame.png'],
    { ensureParent: false }
  );
  return fs.existsSync(fallbackPath) ? fallbackPath : null;
};

export const extractAppNameFromTool = (toolEventData: any): string | null => {
  if (!toolEventData) {
    return null;
  }

  if (
    toolEventData.metadata?.desktopAppleBundleId &&
    typeof toolEventData.metadata.desktopAppleBundleId === 'string'
  ) {
    return toolEventData.metadata.desktopAppleBundleId;
  }

  return null;
};
