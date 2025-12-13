import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../../../utils/path-manager';

const TOOL_INDEX_FILENAME = 'tool-index.json';

export interface ToolIndexEntry {
  sessionId: string;
  relativePath: string;
  createdAt: string;
  updatedAt: string;
}

export type ToolIndex = Record<string, ToolIndexEntry>;

export interface ToolDirectoryInfo {
  toolPath: string;
  sessionId: string;
  indexEntry: ToolIndexEntry;
}

export interface EntryPointInfo {
  absolutePath: string;
  relativePath: string;
}

function normalizeRelativePath(...segments: string[]): string {
  return path
    .join(...segments)
    .split(path.sep)
    .join('/');
}

function sanitizeToolFolderName(toolId: string): string {
  const sanitized = toolId
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-/, '')
    .replace(/-$/, '');
  return sanitized.length > 0 ? sanitized : 'tool';
}

function deriveSessionId(relativePath: string): string {
  const normalized = relativePath.split(/[\\/]+/).filter(Boolean);
  if (normalized.length >= 1) {
    return normalized[0];
  }
  return 'session-default';
}

export function getToolsRoot(): string {
  const toolsRoot = path.join(PathManager.getUserDataPath(), 'tools');
  fs.mkdirSync(toolsRoot, { recursive: true });
  return toolsRoot;
}

export function sanitizeSessionId(raw?: string | null): string {
  const fallback = 'session-default';
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }

  const sanitized = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  return sanitized || fallback;
}

function getToolIndexPath(): string {
  return path.join(getToolsRoot(), TOOL_INDEX_FILENAME);
}

function readToolIndex(): ToolIndex {
  const indexPath = getToolIndexPath();
  if (!fs.existsSync(indexPath)) {
    return {};
  }

  try {
    const raw = fs.readFileSync(indexPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as ToolIndex;
    }
  } catch (error) {
    console.warn('⚠️ [tool-filesystem] Failed to parse tool-index.json, recreating file.', error);
  }

  return {};
}

function writeToolIndex(index: ToolIndex): void {
  const indexPath = getToolIndexPath();
  const serialized = JSON.stringify(index, null, 2);
  fs.writeFileSync(indexPath, `${serialized}\n`, 'utf-8');
}

export function ensureToolDirectory(
  toolId: string,
  rawSessionId?: string | null
): ToolDirectoryInfo {
  const sessionId = sanitizeSessionId(rawSessionId);
  const toolsRoot = getToolsRoot();
  const sessionDir = path.join(toolsRoot, sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const folderName = sanitizeToolFolderName(toolId);
  const toolPath = path.join(sessionDir, folderName);
  fs.mkdirSync(toolPath, { recursive: true });

  const index = readToolIndex();
  const timestamp = new Date().toISOString();
  const relativePath = normalizeRelativePath(sessionId, folderName);

  const existing = index[toolId];
  const entry: ToolIndexEntry = {
    sessionId,
    relativePath,
    createdAt: existing?.createdAt || timestamp,
    updatedAt: timestamp,
  };

  index[toolId] = entry;
  writeToolIndex(index);

  return { toolPath, sessionId, indexEntry: entry };
}

export function getToolIndexEntry(toolId: string): ToolIndexEntry | null {
  const index = readToolIndex();
  return index[toolId] || null;
}

export function resolveToolDirectory(
  toolId: string,
  fallbackSessionId?: string | null
): string | null {
  const toolsRoot = getToolsRoot();
  const index = readToolIndex();
  const indexEntry = index[toolId];

  const candidates: Array<{ absolutePath: string; relativePath?: string; sessionId?: string }> = [];

  if (indexEntry) {
    candidates.push({
      absolutePath: path.join(toolsRoot, indexEntry.relativePath),
      relativePath: indexEntry.relativePath,
      sessionId: indexEntry.sessionId,
    });
  }

  if (fallbackSessionId) {
    const sanitized = sanitizeSessionId(fallbackSessionId);
    const folderName = sanitizeToolFolderName(toolId);
    candidates.push({
      absolutePath: path.join(toolsRoot, sanitized, folderName),
      relativePath: normalizeRelativePath(sanitized, folderName),
      sessionId: sanitized,
    });
  }

  for (const candidate of candidates) {
    if (
      fs.existsSync(candidate.absolutePath) &&
      fs.statSync(candidate.absolutePath).isDirectory()
    ) {
      const relativePath =
        candidate.relativePath ||
        normalizeRelativePath(path.relative(toolsRoot, candidate.absolutePath));
      const sessionId = candidate.sessionId || deriveSessionId(relativePath);
      const existing = index[toolId];
      const timestamp = new Date().toISOString();

      if (!existing || existing.relativePath !== relativePath || existing.sessionId !== sessionId) {
        index[toolId] = {
          sessionId,
          relativePath,
          createdAt: existing?.createdAt || timestamp,
          updatedAt: timestamp,
        };
        writeToolIndex(index);
      } else {
        existing.updatedAt = timestamp;
        index[toolId] = existing;
        writeToolIndex(index);
      }

      return candidate.absolutePath;
    }
  }

  return null;
}

export function resolveEntryPoint(toolDir: string): EntryPointInfo | null {
  // Custom tools only support main.sh
  const mainShPath = path.join(toolDir, 'main.sh');
  if (fs.existsSync(mainShPath)) {
    return {
      absolutePath: mainShPath,
      relativePath: 'main.sh',
    };
  }
  return null;
}

export function touchToolIndexEntry(toolId: string): void {
  const index = readToolIndex();
  const existing = index[toolId];
  if (!existing) {
    return;
  }
  existing.updatedAt = new Date().toISOString();
  index[toolId] = existing;
  writeToolIndex(index);
}
