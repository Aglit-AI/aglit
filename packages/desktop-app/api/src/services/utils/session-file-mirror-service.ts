import * as fs from 'fs';
import * as path from 'path';

import { FileStorageManager } from '../core/file-storage-manager';
import { ToolExecutionContext } from '../tool/tool-provider-types';

export interface SessionFileMirrorInfo {
  originalPath: string;
  mirroredPath: string;
  sessionRelativePath: string;
  sessionUri?: string;
}

export class SessionFileMirrorService {
  private readonly storageManager: FileStorageManager;
  private readonly userDataRoot: string;

  constructor(storageManager?: FileStorageManager) {
    this.storageManager = storageManager ?? new FileStorageManager();
    this.userDataRoot = path.resolve(this.storageManager.userDataPath);
  }

  ensureSessionPath(context?: ToolExecutionContext): string | null {
    if (!context?.agentId || !context?.sessionId) {
      return null;
    }

    return this.storageManager.getFullFilePath(
      ['agents', context.agentId, 'sessions', context.sessionId],
      { ensureDirectory: true }
    );
  }

  buildSessionUri(absolutePath: string): string | undefined {
    const normalizedHost = path.resolve(absolutePath);
    if (!normalizedHost.startsWith(this.userDataRoot)) {
      return undefined;
    }

    const relative = path.relative(this.userDataRoot, normalizedHost);
    if (!relative || relative.startsWith('..')) {
      return undefined;
    }

    const encoded = relative
      .split(path.sep)
      .filter(Boolean)
      .map(segment => encodeURIComponent(segment))
      .join('/');
    return `aglit-session://${encoded}`;
  }

  private normalizeSegments(absolutePath: string): string[] {
    const normalized = absolutePath.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) {
      return ['file'];
    }
    return parts.map(part => part.replace(/[:]/g, ''));
  }

  mirrorFile(
    originalPath: string,
    context?: ToolExecutionContext,
    options?: { subdirectory?: string }
  ): SessionFileMirrorInfo | null {
    const sessionPath = this.ensureSessionPath(context);
    if (!sessionPath) {
      return null;
    }

    const filesRoot = path.join(sessionPath, 'files', options?.subdirectory ?? '');
    fs.mkdirSync(filesRoot, { recursive: true });

    const absoluteOriginal = path.resolve(originalPath);
    const relativeSegments = this.normalizeSegments(absoluteOriginal);
    const targetPath = path.join(filesRoot, ...relativeSegments);

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    try {
      if (fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { force: true });
      }
    } catch (error) {
      console.warn('⚠️ [SessionFileMirrorService] Failed to clear existing mirror entry:', error);
    }

    try {
      fs.symlinkSync(absoluteOriginal, targetPath);
    } catch (error) {
      console.warn('⚠️ [SessionFileMirrorService] Symlink creation failed, copying file instead:', error);
      try {
        fs.copyFileSync(absoluteOriginal, targetPath);
      } catch (copyError) {
        console.warn('⚠️ [SessionFileMirrorService] Failed to copy file into mirror directory:', copyError);
        return null;
      }
    }

    const sessionRelativePath = path.relative(sessionPath, targetPath);

    return {
      originalPath: absoluteOriginal,
      mirroredPath: targetPath,
      sessionRelativePath,
      sessionUri: this.buildSessionUri(targetPath),
    };
  }
}

export const sessionFileMirrorService = new SessionFileMirrorService();

export const ensureSessionPathFromContext = (context?: ToolExecutionContext): string | null =>
  sessionFileMirrorService.ensureSessionPath(context);

export const buildSessionUri = (absolutePath: string): string | undefined =>
  sessionFileMirrorService.buildSessionUri(absolutePath);
