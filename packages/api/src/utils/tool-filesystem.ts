import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

export type EntryPointType = 'main-js' | 'main-sh' | 'main-actions' | 'unknown';

export interface EntryPointInfo {
  absolutePath: string;
  relativePath: string;
  type: EntryPointType;
}

function normalizeRelativePath(...segments: string[]): string {
  return path.join(...segments).split(path.sep).join('/');
}

function sanitizeToolFolderName(toolId: string): string {
  const sanitized = toolId.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-/, '').replace(/-$/, '');
  return sanitized.length > 0 ? sanitized : 'tool';
}

function deriveSessionId(relativePath: string): string {
  const normalized = relativePath.split(/[\\/]+/).filter(Boolean);
  if (normalized.length >= 2) {
    return normalized[0];
  }
  if (normalized.length === 1) {
    return normalized[0] === relativePath ? 'legacy' : normalized[0];
  }
  return 'session-default';
}

export function getToolsRoot(): string {
  const toolsRoot = path.join(os.homedir(), '.aglit-ai', 'tools');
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

export function ensureToolDirectory(toolId: string, rawSessionId?: string | null): ToolDirectoryInfo {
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

export function resolveToolDirectory(toolId: string, fallbackSessionId?: string | null): string | null {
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

  // Legacy path support (pre-session structure)
  const legacyFolderName = sanitizeToolFolderName(toolId);
  candidates.push({
    absolutePath: path.join(toolsRoot, legacyFolderName),
    relativePath: normalizeRelativePath(legacyFolderName),
    sessionId: 'legacy',
  });

  for (const candidate of candidates) {
    if (fs.existsSync(candidate.absolutePath) && fs.statSync(candidate.absolutePath).isDirectory()) {
      const relativePath = candidate.relativePath || normalizeRelativePath(path.relative(toolsRoot, candidate.absolutePath));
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
  const metadataPath = path.join(toolDir, 'metadata.json');
  const candidatePaths: Array<{ relative: string; type: EntryPointType }> = [];

  if (fs.existsSync(metadataPath)) {
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      if (metadata && typeof metadata.entryPoint === 'string' && metadata.entryPoint.trim().length > 0) {
        const relative = metadata.entryPoint.trim();
        const absolute = path.join(toolDir, relative);
        const type: EntryPointType = relative.endsWith('.sh')
          ? 'main-sh'
          : relative.endsWith('.js')
          ? 'main-js'
          : relative.endsWith('.actions')
          ? 'main-actions'
          : 'unknown';
        if (fs.existsSync(absolute)) {
          return {
            absolutePath: absolute,
            relativePath: relative,
            type,
          };
        }
      }
    } catch (error) {
      console.warn('⚠️ [tool-filesystem] Failed to read metadata for entry point:', error);
    }
  }

  candidatePaths.push({ relative: 'main.js', type: 'main-js' });
  candidatePaths.push({ relative: 'main.sh', type: 'main-sh' });
  candidatePaths.push({ relative: 'main.actions', type: 'main-actions' });

  for (const candidate of candidatePaths) {
    const absolute = path.join(toolDir, candidate.relative);
    if (fs.existsSync(absolute)) {
      return {
        absolutePath: absolute,
        relativePath: candidate.relative,
        type: candidate.type,
      };
    }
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
