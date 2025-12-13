import fs from 'fs';
import os from 'os';
import path from 'path';
import { PathManager } from '../../../utils/path-manager';

function getWorkspaceBase(): string {
  return path.join(PathManager.getUserDataPath(), 'tools');
}

export function sanitizeToolBuilderSessionId(sessionId?: string): string {
  if (!sessionId) {
    return 'session-' + Date.now().toString(36);
  }
  const sanitized = sessionId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return sanitized.length > 0 ? sanitized : 'session-' + Date.now().toString(36);
}

export function getToolBuilderWorkspaceRoot(sessionId?: string): string {
  const safeId = sanitizeToolBuilderSessionId(sessionId);
  return path.join(getWorkspaceBase(), safeId);
}

export function ensureToolBuilderWorkspace(sessionId?: string): string {
  const root = getToolBuilderWorkspaceRoot(sessionId);
  fs.mkdirSync(root, { recursive: true });
  return root;
}
