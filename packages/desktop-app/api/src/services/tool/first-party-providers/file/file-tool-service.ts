import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getCodexNativeIoService } from '../../../provider/codex-native-io-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import * as fs from 'fs';
import { isDeepStrictEqual, promisify } from 'node:util';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'crypto';

import {
  isAnySessionAssetUri,
  SESSION_ASSET_SCHEME,
  stripAnySessionAssetScheme,
} from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { PathManager } from '../../../../utils/path-manager';
import { FileStorageManager } from '../../../core/file-storage-manager';
import {
  TerminalSecurityOptions,
  TerminalService,
} from '../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { resolveTerminalIdSelection } from '../terminal/terminal-history-service';

type PermissionKind = 'read' | 'write';

export interface TerminalResolutionResult {
  sessionId: string;
  windowId: string;
  conversationSessionId?: string;
}

const storageManager = new FileStorageManager();

type CanonicalFilePermissions = { read: string[]; write: string[] };
const canonicalFilePermissions = new WeakMap<object, CanonicalFilePermissions>();


function bindCanonicalFilePermissions(scope: NonNullable<ReturnType<TerminalService['getSession']>>, settings: Partial<TerminalSecurityOptions>, employeeId: string, sessionId: string): void {
  const sessionPath = buildSessionPath(employeeId, sessionId);
  const expand = (dir: string): string => {
    if (dir === '*') return '*';
    if (dir === '${session}') return sessionPath;
    if (['${session_tools}', '${sessionTools}', '${tool_builder_tools}'].includes(dir)) {
      return path.join(PathManager.getUserDataPath(), 'tools', sessionId);
    }
    if (['${home}', '${user_home}', '${userHome}'].includes(dir)) return os.homedir();
    return path.resolve(scope.workingDirectory, normalizeInputPath(dir));
  };
  const baseline = [scope.workingDirectory, sessionPath];
  canonicalFilePermissions.set(scope, {
    read: settings.profileId ? (settings.allowedReadDirectories ?? []).map(expand) : baseline,
    write: settings.profileId ? (settings.allowedWriteDirectories ?? []).map(expand) : baseline,
  });
}

export async function ensureTerminalSessionForFileOps(
  terminalService: TerminalService,
  context?: ToolExecutionContext,
  requestedTerminalId?: string
): Promise<TerminalResolutionResult> {
  const conversationSessionId = context?.sessionId?.trim();
  const employeeId = context?.employeeId?.trim();
  if (!employeeId || !conversationSessionId) {
    throw new Error('File access requires an authenticated agent and chat execution context.');
  }
  // Authorization comes from the current registry scope. Persisted terminal
  // profile IDs are historical metadata; the managed VM is the IO boundary.
  const admission = await terminalService.admitRegistryTerminal(context!);
  const assignedSecurity: Partial<TerminalSecurityOptions> = {
    ...admission.securitySettings,
    profileId: admission.profileId,
    nativeRegistryAdmission: admission.receipt,
  };
  let sessionId: string | undefined = conversationSessionId;
  let contextTerminalId: string | undefined;
  let resolvedTerminalId: string | undefined;

  if (typeof context?.windowId === 'string' && context.windowId.trim().length > 0) {
    contextTerminalId = context.windowId.trim();
  }

  let trimmedRequest: string | undefined;
  if (typeof requestedTerminalId === 'string' && requestedTerminalId.trim().length > 0) {
    trimmedRequest = requestedTerminalId.trim();
  }

  resolvedTerminalId = resolveTerminalIdSelection(terminalService, {
    requestedId: trimmedRequest,
    contextTerminalId,
    conversationSessionId,
  });

  const existingScope = resolvedTerminalId ? terminalService.getSession(resolvedTerminalId) : undefined;
  if (existingScope && (existingScope.employeeId !== employeeId || existingScope.sessionId !== conversationSessionId)) {
    throw new Error('File permission scope belongs to another agent or chat.');
  }
  if (existingScope) {
    await terminalService.refreshRegistryTerminalAdmission(existingScope.windowId, context!, admission.receipt);
  }

  if (!resolvedTerminalId) {
    const autoTerminalId = terminalService.generateTerminalId();
    const autoSessionId = sessionId ?? conversationSessionId ?? autoTerminalId;
    const securityOptions: TerminalSecurityOptions = {
      ...assignedSecurity,
      headless: true,
      deferPty: true,
      windowId: autoTerminalId,
      sessionId: autoSessionId,
      privacyMode: 'private',
    };

    await terminalService.getOrCreateSession(autoSessionId, securityOptions, context?.employeeId);
    resolvedTerminalId = autoTerminalId;
  }

  if (!resolvedTerminalId) {
    throw new Error('Failed to resolve terminal session for file operations');
  }

  const resolvedSessionId = sessionId ?? conversationSessionId ?? resolvedTerminalId;
  sessionId = resolvedSessionId;

  if (!terminalService.getSession(resolvedTerminalId)) {
    const securityOptions: TerminalSecurityOptions = {
      ...assignedSecurity,
      headless: true,
      deferPty: true,
      windowId: resolvedTerminalId,
      sessionId: resolvedSessionId,
      privacyMode: 'private',
    };
    await terminalService.getOrCreateSession(
      resolvedSessionId,
      securityOptions,
      employeeId
    );
  }

  const scope = terminalService.getSession(resolvedTerminalId);
  if (!scope || scope.employeeId !== employeeId || scope.sessionId !== conversationSessionId) {
    throw new Error('File permission scope is not bound to the current authenticated agent and chat.');
  }

  bindCanonicalFilePermissions(scope, assignedSecurity, employeeId, conversationSessionId);

  return {
    sessionId: resolvedSessionId,
    windowId: resolvedTerminalId,
    conversationSessionId,
  };
}

export function normalizeInputPath(filePath: string): string {
  if (typeof filePath !== 'string') {
    return String(filePath ?? '');
  }

  let candidate = filePath.trim();
  if (!candidate) {
    return '';
  }

  const finalizePath = (value: string): string => {
    const collapsed = collapseDuplicateUserData(value);
    if (!collapsed) {
      return collapsed;
    }
    const normalized = path.normalize(collapsed);
    return path.isAbsolute(normalized) ? path.resolve(normalized) : normalized;
  };

  // Session asset URIs in any environment's scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging)
  if (isAnySessionAssetUri(candidate)) {
    return finalizePath(resolveSessionUri(candidate));
  }

  if (candidate.startsWith('file://')) {
    try {
      return finalizePath(fileURLToPath(candidate));
    } catch {
      return finalizePath(candidate.replace(/^file:\/\//, ''));
    }
  }

  if (candidate.startsWith('~/')) {
    candidate = path.join(os.homedir(), candidate.slice(2));
    return finalizePath(rebaseToUserDataPath(candidate));
  }

  // Handle relative references like ".aglit-ai/agents/..."
  if (candidate.startsWith('.aglit-ai/')) {
    candidate = path.join(os.homedir(), candidate);
    return finalizePath(rebaseToUserDataPath(candidate));
  }

  if (candidate.startsWith('/session-assets/')) {
    const parts = candidate.split('/').filter(Boolean);
    if (parts.length >= 4 && parts[1] === 'sessions') {
      const [, , sessionSegment, ...rest] = parts;
      if (sessionSegment && rest.length > 0) {
        const basePath = PathManager.getUserDataPath();
        const decodedSession = decodeURIComponent(sessionSegment);
        const decodedRest = rest.map(segment => decodeURIComponent(segment));
        return finalizePath(path.join(basePath, 'sessions', decodedSession, ...decodedRest));
      }
    }
    if (parts.length >= 4 && parts[1] !== 'sessions') {
      const [, agentSegment, sessionSegment, ...rest] = parts;
      // Proof attachments use the agent-owned route. Resolve it through the existing
      // session URI loader; file tools still enforce their read allowlist afterward.
      return finalizePath(
        resolveSessionUri(
          `${SESSION_ASSET_SCHEME}agents/${agentSegment}/sessions/${sessionSegment}/${rest.join('/')}`
        )
      );
    }
  }

  return finalizePath(candidate);
}

function resolveSessionUri(uri: string): string {
  // Session asset URIs in any environment's scheme (aglit-ai, aglit-ai-dev, aglit-ai-staging)
  if (!isAnySessionAssetUri(uri)) {
    throw new Error(`Invalid session URI: ${uri}. Expected scheme: ${SESSION_ASSET_SCHEME}`);
  }
  const uriWithoutScheme = stripAnySessionAssetScheme(uri);
  if (!uriWithoutScheme) {
    throw new Error(`Invalid session URI: ${uri}`);
  }
  const segments = uriWithoutScheme
    .split('/')
    .filter(Boolean)
    .map(segment => decodeURIComponent(segment));

  if (segments.length < 4) {
    throw new Error(`Invalid session URI: ${uri}`);
  }

  const basePath = PathManager.getUserDataPath();
  return path.join(basePath, ...segments);
}

function rebaseToUserDataPath(absolutePath: string): string {
  const userDataPath = PathManager.getUserDataPath();
  const defaultUserData = path.join(os.homedir(), '.aglit-ai');

  // If the path already points at the resolved userData root (e.g., ~/.aglit-ai-dev),
  // return it unchanged to avoid duplicating suffixes like "-dev".
  if (absolutePath.startsWith(userDataPath)) {
    return absolutePath;
  }

  if (
    userDataPath &&
    defaultUserData &&
    absolutePath.startsWith(defaultUserData) &&
    userDataPath !== defaultUserData
  ) {
    const suffix = absolutePath.slice(defaultUserData.length);
    return path.join(userDataPath, suffix);
  }

  return absolutePath;
}

function collapseDuplicateUserData(absolutePath: string): string {
  const userDataPath = PathManager.getUserDataPath();
  const defaultUserData = path.join(os.homedir(), '.aglit-ai');

  const collapse = (base: string, current: string): string => {
    if (!base) return current;
    const first = current.indexOf(base);
    const last = current.lastIndexOf(base);
    if (first >= 0 && last > first) {
      return base + current.slice(last + base.length);
    }
    return current;
  };

  let collapsed = collapse(userDataPath, absolutePath);
  collapsed = collapse(defaultUserData, collapsed);
  return collapsed;
}

export function resolveAbsoluteFilePath(
  normalizedPath: string,
  terminalService: TerminalService,
  windowId?: string,
  fallbackWorkingDirectory?: string
): string {
  if (!normalizedPath) {
    return normalizedPath;
  }

  if (path.isAbsolute(normalizedPath)) {
    return path.resolve(normalizedPath);
  }

  if (windowId) {
    const session = terminalService.getSession(windowId);
    if (session?.workingDirectory) {
      return path.resolve(session.workingDirectory, normalizedPath);
    }
  }

  // Use fallback working directory if provided (e.g., session directory for preview)
  if (fallbackWorkingDirectory) {
    return path.resolve(fallbackWorkingDirectory, normalizedPath);
  }

  return path.resolve(process.cwd(), normalizedPath);
}

export function resolveSessionRelativeFilePath(
  normalizedPath: string,
  sessionId?: string | null
): string | null {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || !normalizedPath || path.isAbsolute(normalizedPath)) {
    return null;
  }

  const sessionRoot = path.resolve(PathManager.getUserDataPath(), 'sessions', trimmedSessionId);
  const candidate = path.resolve(sessionRoot, normalizedPath);
  const relative = path.relative(sessionRoot, candidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return candidate;
}

/**
 * Build session directory path from employeeId and sessionId.
 */
export function buildSessionPath(employeeId: string, sessionId: string): string {
  const basePath = PathManager.getUserDataPath();
  return path.join(basePath, 'sessions', sessionId);
}

export type SessionReadLinkType = 'source' | 'existing' | 'symlink' | 'hardlink' | 'copy';

export async function ensureSessionReadLink(params: {
  originalBytes?: Buffer;
  sourcePath: string;
  employeeId: string;
  sessionId: string;
}): Promise<{ sessionReadPath: string; linkType: SessionReadLinkType }> {
  const { sourcePath, employeeId, sessionId } = params;
  const sessionPath = buildSessionPath(employeeId, sessionId);
  const normalizedSource = path.resolve(sourcePath);

  const assertReadableFile = (candidatePath: string): void => {
    const handle = fs.openSync(candidatePath, 'r');
    try {
      const probe = Buffer.alloc(1);
      fs.readSync(handle, probe, 0, 1, 0);
    } finally {
      fs.closeSync(handle);
    }
  };

  const normalizeForCompare = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value;

  const sessionPrefix = normalizeForCompare(`${sessionPath}${path.sep}`);
  if (normalizeForCompare(normalizedSource).startsWith(sessionPrefix)) {
    assertReadableFile(normalizedSource);
    return { sessionReadPath: normalizedSource, linkType: 'source' };
  }

  const mirrorDir = path.join(sessionPath, 'file-reads');
  await getCodexNativeIoService().createDirectory(mirrorDir);

  const ext = path.extname(normalizedSource);
  const baseName = path.basename(normalizedSource, ext);
  const safeBase = baseName.replace(/[^A-Za-z0-9._-]/g, '_');
  const hash = createHash('sha256').update(normalizedSource).digest('hex').slice(0, 10);
  const fileName = `${safeBase}-${hash}${ext}`;
  const linkPath = path.join(mirrorDir, fileName);

  // Copy to a new inode before atomic publication. Historical mirrors may be
  // hardlinks to the source: copying over them would mutate the source itself.
  const stagingPath = path.join(mirrorDir, `.snapshot-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    if (params.originalBytes !== undefined) {
      await getCodexNativeIoService().writeFile(stagingPath, params.originalBytes);
    } else {
      await getCodexNativeIoService().copyFile(normalizedSource, stagingPath);
    }
    assertReadableFile(stagingPath);
    // Publication is Aglit's managed-asset lifecycle, not an agent file action.
    // Rename replaces only this deterministic owned mirror; prior evidence stays
    // intact if native copy or readability verification fails.
    fs.renameSync(stagingPath, linkPath);
  } finally {
    if (fs.existsSync(stagingPath)) await getCodexNativeIoService().removeFile(stagingPath);
  }
  return { sessionReadPath: linkPath, linkType: 'copy' };
}

async function checkProjectMount(paths: Iterable<string>, stats?: fs.Stats): Promise<void> {
  // A local file created under an empty mount point can resolve successfully.
  // Never report that detached copy as a shared project read or update.
  if (process.platform === 'darwin') {
    const base = path.join(os.homedir(), '.aglit-ai', 'project-mounts');
    for (const file of paths) {
      const [profile, share] = path.relative(base, file).split(path.sep);
      if (!/^[a-f0-9]{12}$/.test(profile) || !share?.startsWith('aglit-smb-') || share.includes('.')) continue;
      const parent = path.join(base, profile);
      const root = await fs.promises.stat(path.join(parent, share));
      if (root.dev === (await fs.promises.stat(parent)).dev || (stats && stats.dev !== root.dev))
        throw new Error('Project share disconnected during file inspection. Wait for it to reconnect.');
    }
  }
}

export async function ensureParentDirectoryExists(targetPath: string): Promise<void> {
  const parent = path.dirname(targetPath);
  const resolved = canonicalizeFileAccessPath(parent);
  const paths = new Set([parent, resolved]);
  // An SMB peer may permit creating files but deny a redundant mkdir.
  // Never create a local directory under a detached project share.
  const existing = await fs.promises.stat(parent).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  await checkProjectMount(paths, existing);
  if (existing) {
    if (!existing.isDirectory()) throw new Error('File parent is not a directory.');
    return;
  }
  try {
    await getCodexNativeIoService().createDirectory(parent);
  } catch (error) {
    // Another writer may have created the same parent. Never replay a file write.
    const created = await fs.promises.lstat(parent).catch(() => undefined);
    if (!created?.isDirectory()) {
      throw new Error('Could not create parent directory before writing file. ' +
        (error instanceof Error ? error.message : String(error)));
    }
  }
  if (canonicalizeFileAccessPath(parent) !== resolved) {
    throw new Error('File parent changed during directory creation.');
  }
  const created = await fs.promises.stat(parent);
  if (!created.isDirectory()) throw new Error('File parent is not a directory.');
  await checkProjectMount(paths, created);
}

// Resolve the nearest existing ancestor so a symlink cannot escape a granted root,
// including writes to files that do not exist yet.
export function canonicalizeFileAccessPath(targetPath: string): string {
  let ancestor = path.resolve(targetPath);
  const suffix: string[] = [];
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Cannot resolve filesystem permission root.');
    // A dangling symlink is not a safe nonexistent destination.
    try { if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error('Dangling symlink denied.'); }
    catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
    suffix.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  return path.join(fs.realpathSync(ancestor), ...suffix);
}

function containsFile(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function isPathWithinAllowed(targetPath: string, allowedDirectories: string[]): boolean {
  if (!allowedDirectories || allowedDirectories.length === 0) {
    return false; // An empty grant never authorizes filesystem access.
  }

  const normalizedTarget = canonicalizeFileAccessPath(targetPath);

  for (const dir of allowedDirectories) {
    if (dir === '*') {
      return true; // Explicit allow-all
    }
    const normalizedDir = canonicalizeFileAccessPath(dir);
    if (containsFile(normalizedDir, normalizedTarget)) return true;
  }
  return false;
}

function fileAccessScope(
  kind: PermissionKind,
  terminalService: TerminalService,
  windowId: string | undefined
) {
  if (!windowId) throw new Error('File access requires a resolved permission scope.');
  const session = terminalService.getSession(windowId);
  if (!session) throw new Error('File permission scope no longer exists.');

  const allowed =
    kind === 'write' ? session.allowedWriteDirectories : session.allowedReadDirectories;
  const canonical = canonicalFilePermissions.get(session);
  if (!canonical) throw new Error('File permission scope has not been bound to current authoritative actor configuration.');
  const current = kind === 'write' ? canonical.write : canonical.read;
  return { session, allowed: allowed ?? [], current };
}

// Keep mapped-drive semantics without blocking the relay on a slow project mount.
// Creation still needs the separate nearest-existing-ancestor checks.
const resolveExistingPath = promisify(fs.realpath);
export async function statFileForView(
  terminalService: TerminalService, windowId: string, absolutePath: string
): Promise<fs.Stats> {
  return statAuthorizedExistingFile(terminalService, windowId, absolutePath, 'view');
}

export async function statAuthorizedExistingFile(
  terminalService: TerminalService, windowId: string, absolutePath: string, operation: 'view' | 'update'
): Promise<fs.Stats> {
  const kinds: PermissionKind[] = operation === 'update' ? ['read', 'write'] : ['read'];
  const scopes = kinds.map(kind => {
    const scope = fileAccessScope(kind, terminalService, windowId);
    return { kind, session: scope.session, grants: [...scope.allowed], current: [...scope.current] };
  });
  const target = await resolveExistingPath(absolutePath).catch(async (error: NodeJS.ErrnoException) => {
    if (process.platform !== 'darwin' ||
        !['ENOENT', 'ENXIO', 'ENOTCONN', 'ESTALE', 'EIO', 'ETIMEDOUT'].includes(error.code ?? '')) throw error;
    const { waitForMacProjectRemount } = await import('../../../devices/folder-sync-service');
    if (!await waitForMacProjectRemount(storageManager, absolutePath)) throw error;
    // Resolve the original path again, then check both grants and session as usual.
    return resolveExistingPath(absolutePath);
  });
  const permitted = async (roots: string[]) => {
    for (const root of roots) {
      if (root === '*') return true;
      try {
        if (containsFile(await resolveExistingPath(path.resolve(root)), target)) return true;
      } catch (error) {
        // An absent grant cannot contain an existing file. All other errors fail closed.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return false;
  };
  for (const { kind, grants, current } of scopes) {
    if (!(await permitted(grants)) || !(await permitted(current))) {
      throw new Error(`Insufficient ${kind} permissions for ${absolutePath}. Allowed ${kind} directories: ${grants.join(', ') || 'none'}`);
    }
  }
  const stats = await fs.promises.stat(target);
  await checkProjectMount(new Set([absolutePath, target]), stats);
  if (await resolveExistingPath(absolutePath) !== target) throw new Error('File changed during inspection');
  for (const { kind, session, grants, current } of scopes) {
    const latest = fileAccessScope(kind, terminalService, windowId);
    if (latest.session !== session || !isDeepStrictEqual(grants, latest.allowed) ||
        !isDeepStrictEqual(current, latest.current)) {
      throw new Error('File permission scope changed during inspection.');
    }
  }
  return stats;
}

function assertPathAllowed(
  kind: PermissionKind,
  terminalService: TerminalService,
  windowId: string | undefined,
  absolutePath: string
): void {
  const { allowed, current } = fileAccessScope(kind, terminalService, windowId);
  if (isPathWithinAllowed(absolutePath, allowed) && isPathWithinAllowed(absolutePath, current)) {
    return;
  }

  const label = kind === 'write' ? 'write' : 'read';
  const allowListText = (allowed ?? []).length ? allowed!.join(', ') : 'none';
  throw new Error(
    `Insufficient ${label} permissions for ${absolutePath}. Allowed ${label} directories: ${allowListText}`
  );
}

export function assertPathAllowedForWrite(
  terminalService: TerminalService,
  windowId: string | undefined,
  absolutePath: string
): void {
  assertPathAllowed('write', terminalService, windowId, absolutePath);
}

export function assertPathAllowedForRead(
  terminalService: TerminalService,
  windowId: string | undefined,
  absolutePath: string
): void {
  assertPathAllowed('read', terminalService, windowId, absolutePath);
}

export async function createFileBackup(
  sourcePath: string,
  options?: {
    backupDirectory?: string;
    includePathHash?: boolean;
  }
): Promise<string | null> {
  try {
    const stats = await fs.promises.stat(sourcePath);
    if (stats.isDirectory()) {
      return null;
    }

    const dir = options?.backupDirectory ?? path.dirname(sourcePath);
    await getCodexNativeIoService().createDirectory(dir);
    const base = path.basename(sourcePath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const hashSuffix = options?.includePathHash
      ? `-${createHash('sha256').update(sourcePath).digest('hex').slice(0, 10)}`
      : '';
    let backupPath = path.join(dir, `${base}.bak-${stamp}${hashSuffix}`);

    // Avoid collisions in hot loops
    let counter = 1;
    while (await fs.promises.lstat(backupPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })) {
      backupPath = path.join(dir, `${base}.bak-${stamp}-${counter++}`);
    }

    await getCodexNativeIoService().copyFile(sourcePath, backupPath);
    return backupPath;
  } catch (error) {
    console.warn('[file-tool-service] Failed to create backup', error);
    return null;
  }
}

export async function createSessionFileBackup(params: {
  sourcePath: string;
  employeeId: string;
  sessionId: string;
}): Promise<string | null> {
  const { sourcePath, employeeId, sessionId } = params;
  try {
    const sessionPath = resolveSessionPath(storageManager, {
      employeeId,
      sessionId,
      ensureDirectory: true,
    });
    const backupDir = path.join(sessionPath, 'file-backups');
    await getCodexNativeIoService().createDirectory(backupDir);
    return await createFileBackup(sourcePath, {
      backupDirectory: backupDir,
      includePathHash: true,
    });
  } catch (error) {
    console.warn('[file-tool-service] Failed to create session backup', error);
    return null;
  }
}

export function inferTextFormatFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.ts':
    case '.cts':
      return 'typescript';
    case '.tsx':
      return 'tsx';
    case '.js':
    case '.cjs':
    case '.mjs':
      return 'javascript';
    case '.jsx':
      return 'jsx';
    case '.json':
      return 'json';
    case '.md':
    case '.mdx':
      return 'markdown';
    case '.yml':
    case '.yaml':
      return 'yaml';
    case '.sh':
    case '.bash':
      return 'shell';
    case '.py':
      return 'python';
    case '.rb':
      return 'ruby';
    case '.go':
      return 'go';
    case '.rs':
      return 'rust';
    case '.java':
      return 'java';
    case '.swift':
      return 'swift';
    case '.cs':
      return 'csharp';
    case '.txt':
      return 'plain';
    case '.html':
    case '.htm':
      return 'html';
    case '.css':
      return 'css';
    case '.scss':
    case '.sass':
      return 'scss';
    case '.sql':
      return 'sql';
    default:
      return 'plain';
  }
}

const BINARY_EXTENSIONS = new Set(
  [
    '.jpg',
    '.jpeg',
    '.png',
    '.gif',
    '.bmp',
    '.ico',
    '.svg',
    '.webp',
    '.pdf',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.ppt',
    '.pptx',
    '.zip',
    '.tar',
    '.gz',
    '.rar',
    '.7z',
    '.mp3',
    '.mp4',
    '.avi',
    '.mov',
    '.wav',
    '.m4v',
    '.webm',
    '.glb',
    '.gltf',
    '.stl',
    '.fbx',
    '.obj',
    '.usdz',
    '.exe',
    '.dll',
    '.so',
    '.dylib',
    '.bin',
    '.dat',
    '.db',
    '.sqlite',
  ].map(ext => ext.toLowerCase())
);

const MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.stl': 'model/stl',
  '.fbx': 'application/octet-stream',
  '.obj': 'model/obj',
  '.usdz': 'model/vnd.usdz+zip',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
};

const DEFAULT_STREAM_TEXT_MAX_CHARS = 120_000;

export function isBinaryFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function formatBinaryStreamSummary(filePath: string, metadata?: Record<string, unknown>): string {
  const sizeValue = metadata?.fileSize;
  const hasNumericSize =
    typeof sizeValue === 'number' && Number.isFinite(sizeValue) && sizeValue > 0;
  const sizeSuffix = hasNumericSize ? ` (${formatFileSize(sizeValue)})` : '';
  return `[Binary file: ${filePath}${sizeSuffix}]`;
}

export function sanitizeFileStreamText(params: {
  filePath: string;
  content: string;
  metadata?: Record<string, unknown>;
  maxChars?: number;
}): string {
  const { filePath, content, metadata, maxChars = DEFAULT_STREAM_TEXT_MAX_CHARS } = params;

  if (typeof content !== 'string') {
    return '';
  }

  const explicitBinary = metadata?.isBinary === true;
  const nullByteDetected = content.includes('\u0000');
  if (explicitBinary || isBinaryFilePath(filePath) || nullByteDetected) {
    return formatBinaryStreamSummary(filePath, metadata);
  }

  if (content.length <= maxChars) {
    return content;
  }

  const truncatedChars = content.length - maxChars;
  return `${content.slice(0, maxChars)}\n\n[Truncated ${truncatedChars.toLocaleString()} characters for live stream]`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(2)} ${units[unitIndex]}`;
}

export function inferMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPE_BY_EXTENSION[ext] || 'application/octet-stream';
}

export async function persistFilePreviewAsset(params: {
  sourcePath: string;
  employeeId: string;
  sessionId: string;
  subdirectory?: string;
}): Promise<{
  sessionAssetUri: string;
  sharedPath: string;
  destinationPath: string;
  fileName: string;
}> {
  const { sourcePath, employeeId, sessionId, subdirectory } = params;
  const relativeSegments = (
    subdirectory ? subdirectory.split('/') : ['terminal', 'shared-files']
  ).filter(Boolean);
  const targetDir = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, ...relativeSegments);
  await getCodexNativeIoService().createDirectory(targetDir);

  const fileName = `${Date.now()}-${path.basename(sourcePath)}`;
  const destinationPath = path.join(targetDir, fileName);
  await getCodexNativeIoService().copyFile(sourcePath, destinationPath);

  const encodedAgent = encodeURIComponent(employeeId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRelative = relativeSegments.map(segment => encodeURIComponent(segment)).join('/');
  const sessionAssetUri = encodedRelative
    ? `/session-assets/${encodedAgent}/${encodedSession}/${encodedRelative}/${encodeURIComponent(fileName)}`
    : `/session-assets/${encodedAgent}/${encodedSession}/${encodeURIComponent(fileName)}`;
  const sharedPath = employeeStoragePath('~/.aglit-ai', employeeId, 'sessions', sessionId, ...relativeSegments, fileName);

  return {
    sessionAssetUri,
    sharedPath,
    destinationPath,
    fileName,
  };
}

export function createTextAssetEventMetadata(params: {
  filePath: string;
  message: string;
  content: string;
  format?: string | null;
  metadata?: Record<string, unknown>;
  title?: string;
  status?: 'running' | 'ended' | 'error';
}) {
  const { filePath, message, content, metadata, title, status, format } = params;
  return {
    title: title ?? filePath,
    status: status ?? 'ended',
    message,
    metadata: {
      filePath,
      statusMessage: message,
      snapshotText: sanitizeFileStreamText({ filePath, content, metadata }),
      snapshotFormat: format ?? 'plain',
      ...(metadata || {}),
    },
  };
}


export async function supervisedWrite(file: string, employeeId: string, sessionId: string) {
  if (process.platform !== 'win32' && (process.platform !== 'darwin' ||
      !file.startsWith(path.join(os.homedir(), '.aglit-ai', 'project-mounts') + path.sep))) return;
  const { projectWriteTarget } = await import('../../../devices/folder-sync-service');
  const target = projectWriteTarget(storageManager, file);
  if (!target) return;
  const session = resolveSessionPath(storageManager, { employeeId, sessionId, ensureDirectory: true });
  return { ...target, drafts: path.join(session, 'pending-project-edits') };
}
