import { createHash, randomUUID } from 'crypto';
import type { Dirent } from 'fs';
import { promises as fs } from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import AdmZip from 'adm-zip';

import { FileStorageManager } from '../core/file-storage-manager';
import { LocalToolsProviderService } from './local-tools-provider-service';
import { ToolsProviderService } from './tools-provider-service';
import { refreshActionToolsContent } from './action-tools-content-refresh.cjs';

const ACTION_TOOL_PACKAGE_IDS = ['tools', 'app-tools', 'device-tools'] as const;
type ActionToolPackageId = (typeof ACTION_TOOL_PACKAGE_IDS)[number];

const ACTION_TOOLS_ROOT_DIR = 'action-tools';
const ACTION_TOOLS_BIN_DIR = 'bin';
const UPDATE_STATE_DIR = '.remote-update';
const UPDATE_STATE_FILE = 'state.json';
const REMOTE_UPDATE_MARKER_FILE = '.aglit-remote-update-state.json';
const DEFAULT_GITHUB_REPO = 'Aglit-AI/aglit-default-workspace-release';
const DEFAULT_GITHUB_MANIFEST_ASSET = 'action-tools-manifest.json';
const DEFAULT_UPDATE_INTERVAL_MS = 60 * 60 * 1000;
const MIN_UPDATE_INTERVAL_MS = 60 * 1000;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const STATIC_IMPORT_SPECIFIER_PATTERNS = [
  /(?:import\s+[^'"]*?\s+from\s+|export\s+[^'"]*?\s+from\s+)['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /import\(\s*['"]([^'"]+)['"]\s*\)/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
];

interface ActionToolsBundleEntry {
  packageId: ActionToolPackageId;
  url: string;
  sha256?: string;
}

interface ActionToolsArchiveEntry {
  url: string;
  sha256?: string;
  rootDir?: string;
  packageIds?: ActionToolPackageId[];
}

interface ActionToolsUpdateManifest {
  version?: string;
  releaseTag?: string;
  generatedAt?: string;
  bundles?: ActionToolsBundleEntry[];
  packages?: Partial<Record<ActionToolPackageId, { url?: string; sha256?: string }>>;
  archive?: ActionToolsArchiveEntry;
}

interface NormalizedActionToolsManifest {
  version: string;
  manifestHash: string;
  source:
    | {
        type: 'archive';
        archive: ActionToolsArchiveEntry;
      }
    | {
        type: 'bundles';
        bundles: ActionToolsBundleEntry[];
      };
}

interface ActionToolsAutoUpdateState {
  lastCheckedAt?: string;
  lastAppliedAt?: string;
  lastAppliedVersion?: string;
  lastAppliedManifestHash?: string;
  lastManifestUrl?: string;
  lastError?: string;
}

export interface ActionToolsAutoUpdateConfig {
  enabled: boolean;
  intervalMs: number;
  manifestUrl?: string;
  githubRepo?: string;
  githubManifestAssetName: string;
  githubToken?: string;
}

interface ActionToolsAutoUpdateRunContext {
  userDataPath: string;
  config: ActionToolsAutoUpdateConfig;
  onToolsUpdated?: () => Promise<void>;
}

export interface ActionToolsAutoUpdateRunResult {
  ran: boolean;
  applied: boolean;
  skippedReason?: 'disabled' | 'misconfigured' | 'unchanged';
  version?: string;
  manifestUrl?: string;
  appliedPackages: ActionToolPackageId[];
}

interface ResolvedManifestReference {
  manifestUrl: string;
  assetApiUrlByName?: Record<string, string>;
}

function toOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return undefined;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isActionToolPackageId(value: string): value is ActionToolPackageId {
  return (ACTION_TOOL_PACKAGE_IDS as readonly string[]).includes(value);
}

function resolveSha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function normalizeExpectedSha(value?: string): string | null {
  const trimmed = toOptionalTrimmedString(value);
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed
    .replace(/^sha256:/i, '')
    .trim()
    .toLowerCase();
  return /^[a-f0-9]{64}$/.test(normalized) ? normalized : null;
}

function parseRepoSlug(input?: string): string | null {
  const value = toOptionalTrimmedString(input);
  if (!value) return null;

  try {
    const parsedUrl = new URL(value);
    if (parsedUrl.hostname.endsWith('github.com')) {
      const segments = parsedUrl.pathname.split('/').filter(Boolean);
      if (segments.length >= 2) {
        return `${segments[0]}/${segments[1]}`;
      }
    }
  } catch {
    // Not a URL; fall through to slug parser.
  }

  const match = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) {
    return null;
  }
  return `${match[1]}/${match[2]}`;
}

function resolveSourceFromReference(reference: string, baseReference?: string): string {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new Error('Empty source reference');
  }

  if (/^[a-z]+:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const normalizedBase = toOptionalTrimmedString(baseReference);
  if (normalizedBase) {
    if (/^[a-z]+:\/\//i.test(normalizedBase)) {
      return new URL(trimmed, normalizedBase).toString();
    }

    const basePath = path.isAbsolute(normalizedBase)
      ? normalizedBase
      : path.resolve(process.cwd(), normalizedBase);
    return path.resolve(path.dirname(basePath), trimmed);
  }

  return path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
}

function resolveLocalPathFromSource(source: string): string | null {
  if (source.startsWith('file://')) {
    return fileURLToPath(source);
  }
  if (/^[a-z]+:\/\//i.test(source)) {
    return null;
  }
  return source;
}

async function readBytesFromSource(options: {
  source: string;
  maxBytes: number;
  headers?: Record<string, string>;
}): Promise<Buffer> {
  const localPath = resolveLocalPathFromSource(options.source);
  if (localPath) {
    const fileBuffer = await fs.readFile(localPath);
    if (fileBuffer.byteLength > options.maxBytes) {
      throw new Error(
        `Local file exceeds size limit (${fileBuffer.byteLength} > ${options.maxBytes} bytes): ${localPath}`
      );
    }
    return fileBuffer;
  }

  const response = await fetch(options.source, {
    method: 'GET',
    headers: options.headers,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      body || `Failed to download ${options.source} (${response.status} ${response.statusText})`
    );
  }

  const contentLength = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
    throw new Error(
      `Download exceeds size limit (${contentLength} > ${options.maxBytes} bytes): ${options.source}`
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > options.maxBytes) {
    throw new Error(
      `Downloaded payload exceeds size limit (${bytes.byteLength} > ${options.maxBytes} bytes): ${options.source}`
    );
  }
  return bytes;
}

async function extractZipToDirectory(zipBuffer: Buffer, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const tempZipPath = path.join(
    targetDir,
    `.archive-${Date.now()}-${randomUUID().slice(0, 8)}.zip`
  );
  await fs.writeFile(tempZipPath, zipBuffer);

  try {
    const zip = new AdmZip(tempZipPath);
    const entries = zip.getEntries();
    if (entries.length === 0) {
      throw new Error('ZIP payload contains no entries.');
    }

    for (const entry of entries) {
      const entryName = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!entryName) {
        continue;
      }

      const destination = path.resolve(targetDir, entryName);
      if (destination !== targetDir && !destination.startsWith(`${targetDir}${path.sep}`)) {
        throw new Error(`ZIP entry escapes extraction root: ${entry.entryName}`);
      }

      if (entry.isDirectory) {
        await fs.mkdir(destination, { recursive: true });
        continue;
      }

      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, entry.getData());
    }
  } finally {
    await fs.rm(tempZipPath, { force: true });
  }
}

async function hasLoadableActionToolMetadata(toolsRoot: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(toolsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const toolRoot = path.join(toolsRoot, entry.name);
      const metadataPath = path.join(toolRoot, 'metadata.json');
      const contractPath = path.join(toolRoot, 'action-schemas.generated.json');
      if ((await pathExists(metadataPath)) || (await pathExists(contractPath))) {
        return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}

async function collectJavaScriptFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];
  const queue: string[] = [rootDir];

  while (queue.length > 0) {
    const currentDir = queue.shift();
    if (!currentDir) {
      continue;
    }
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
        continue;
      }
      if (entry.isFile() && /\.(?:c|m)?js$/i.test(entry.name)) {
        files.push(fullPath);
      }
    }
  }

  return files;
}

async function isFilePath(targetPath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(targetPath);
    return stats.isFile();
  } catch {
    return false;
  }
}

async function hasResolvableRelativeImportTarget(basePath: string): Promise<boolean> {
  const candidates = [
    basePath,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    `${basePath}.json`,
    path.join(basePath, 'index.js'),
    path.join(basePath, 'index.mjs'),
    path.join(basePath, 'index.cjs'),
  ];
  for (const candidate of candidates) {
    if (await isFilePath(candidate)) {
      return true;
    }
  }
  return false;
}

export async function verifyActionToolsPackageImports(
  rootDir: string,
  label: string
): Promise<void> {
  const jsFiles = await collectJavaScriptFiles(rootDir);
  const missing: Array<{ importer: string; specifier: string }> = [];

  for (const filePath of jsFiles) {
    let source = '';
    try {
      source = await fs.readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const pattern of STATIC_IMPORT_SPECIFIER_PATTERNS) {
      for (const match of source.matchAll(pattern)) {
        const specifier = (match[1] || '').trim();
        if (!specifier.startsWith('.')) {
          continue;
        }
        const resolvedBasePath = path.resolve(path.dirname(filePath), specifier);
        if (!(await hasResolvableRelativeImportTarget(resolvedBasePath))) {
          missing.push({
            importer: path.relative(rootDir, filePath),
            specifier,
          });
        }
      }
    }
  }

  if (missing.length === 0) {
    return;
  }

  const details = missing
    .slice(0, 40)
    .map(entry => `- ${entry.importer} -> ${entry.specifier}`)
    .join('\n');
  const suffix = missing.length > 40 ? `\n...and ${missing.length - 40} more.` : '';
  throw new Error(
    `Action-tools import sanity check failed for ${label}. Unresolved relative imports:\n${details}${suffix}`
  );
}

async function resolveExtractedPackageRoot(options: {
  extractionRoot: string;
  packageId: ActionToolPackageId;
  archiveRootDir?: string;
}): Promise<string | null> {
  const directCandidates = [
    path.join(options.extractionRoot, options.packageId),
    path.join(options.extractionRoot, 'action-tools', options.packageId),
  ];

  if (options.archiveRootDir) {
    directCandidates.unshift(
      path.join(options.extractionRoot, options.archiveRootDir, options.packageId)
    );
  }

  for (const candidate of directCandidates) {
    if ((await pathExists(candidate)) && (await hasLoadableActionToolMetadata(candidate))) {
      return candidate;
    }
  }

  let fallback: string | null = null;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: options.extractionRoot, depth: 0 }];
  const maxDepth = 4;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;

    const currentDir = current.dir;
    const currentDepth = current.depth;

    if (await hasLoadableActionToolMetadata(currentDir)) {
      const normalizedBasename = path.basename(currentDir);
      if (normalizedBasename === options.packageId) {
        return currentDir;
      }
      if (!fallback) {
        fallback = currentDir;
      }
    }

    if (currentDepth >= maxDepth) {
      continue;
    }

    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      queue.push({
        dir: path.join(currentDir, entry.name),
        depth: currentDepth + 1,
      });
    }
  }

  return fallback;
}

async function refreshInstalledPackage(sourceRoot: string, targetRoot: string, provenance: string): Promise<void> {
  const result = refreshActionToolsContent({
    sourceRoot,
    targetRoot,
    backupRoot: path.join(path.dirname(targetRoot), UPDATE_STATE_DIR, 'backups'),
    provenance,
  });
  if (result.conflicts.length) {
    throw new Error(`Action-tools refresh requires review for ${targetRoot}: ${result.conflicts.join(', ')}. See .aglit-content-refresh.json; installed edits were preserved.`);
  }
}

async function summarizeDirectoryTree(rootDir: string, maxDepth: number = 3): Promise<string> {
  const lines: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    const relative =
      current.dir === rootDir
        ? '.'
        : path.relative(rootDir, current.dir) || path.basename(current.dir);
    lines.push(`${'  '.repeat(current.depth)}${relative}`);

    if (current.depth >= maxDepth) {
      continue;
    }

    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        lines.push(`${'  '.repeat(current.depth + 1)}${entry.name}`);
        continue;
      }
      queue.push({
        dir: path.join(current.dir, entry.name),
        depth: current.depth + 1,
      });
    }
  }

  return lines.join('\n');
}

async function readState(statePath: string): Promise<ActionToolsAutoUpdateState> {
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw) as ActionToolsAutoUpdateState;
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

async function writeState(statePath: string, state: ActionToolsAutoUpdateState): Promise<void> {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.tmp-${Date.now()}-${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await fs.rename(tempPath, statePath);
}

function normalizeManifestPayload(
  payload: ActionToolsUpdateManifest,
  manifestUrl: string
): NormalizedActionToolsManifest {
  const archive = payload.archive;
  if (archive?.url) {
    const packageIds = Array.isArray(archive.packageIds)
      ? archive.packageIds.filter(isActionToolPackageId)
      : [...ACTION_TOOL_PACKAGE_IDS];
    if (packageIds.length === 0) {
      throw new Error('Action-tools manifest archive has no valid packageIds.');
    }
    const normalizedArchive: ActionToolsArchiveEntry = {
      url: resolveSourceFromReference(archive.url, manifestUrl),
      ...(toOptionalTrimmedString(archive.sha256) ? { sha256: archive.sha256 } : {}),
      ...(toOptionalTrimmedString(archive.rootDir) ? { rootDir: archive.rootDir?.trim() } : {}),
      packageIds,
    };

    const manifestFingerprint = JSON.stringify({
      sourceType: 'archive',
      archive: normalizedArchive,
    });
    const manifestHash = createHash('sha256').update(manifestFingerprint).digest('hex');
    const version =
      toOptionalTrimmedString(payload.version) ||
      toOptionalTrimmedString(payload.releaseTag) ||
      manifestHash.slice(0, 16);

    return {
      version,
      manifestHash,
      source: {
        type: 'archive',
        archive: normalizedArchive,
      },
    };
  }

  const bundleEntries: ActionToolsBundleEntry[] = [];

  if (Array.isArray(payload.bundles)) {
    for (const rawBundle of payload.bundles) {
      if (!rawBundle || typeof rawBundle !== 'object') {
        continue;
      }
      if (!isActionToolPackageId(rawBundle.packageId)) {
        continue;
      }
      const bundleUrl = toOptionalTrimmedString(rawBundle.url);
      if (!bundleUrl) {
        continue;
      }
      bundleEntries.push({
        packageId: rawBundle.packageId,
        url: resolveSourceFromReference(bundleUrl, manifestUrl),
        ...(toOptionalTrimmedString(rawBundle.sha256) ? { sha256: rawBundle.sha256 } : {}),
      });
    }
  }

  if (payload.packages && typeof payload.packages === 'object') {
    for (const packageId of ACTION_TOOL_PACKAGE_IDS) {
      const packageEntry = payload.packages[packageId];
      if (!packageEntry || typeof packageEntry !== 'object') {
        continue;
      }
      const packageUrl = toOptionalTrimmedString(packageEntry.url);
      if (!packageUrl) {
        continue;
      }
      bundleEntries.push({
        packageId,
        url: resolveSourceFromReference(packageUrl, manifestUrl),
        ...(toOptionalTrimmedString(packageEntry.sha256) ? { sha256: packageEntry.sha256 } : {}),
      });
    }
  }

  if (bundleEntries.length === 0) {
    throw new Error('Action-tools manifest does not include archive or bundles.');
  }

  const dedupedByPackage = new Map<ActionToolPackageId, ActionToolsBundleEntry>();
  for (const bundleEntry of bundleEntries) {
    dedupedByPackage.set(bundleEntry.packageId, bundleEntry);
  }
  const normalizedBundles = Array.from(dedupedByPackage.values()).sort((a, b) =>
    a.packageId.localeCompare(b.packageId)
  );

  const manifestFingerprint = JSON.stringify({
    sourceType: 'bundles',
    bundles: normalizedBundles,
  });
  const manifestHash = createHash('sha256').update(manifestFingerprint).digest('hex');
  const version =
    toOptionalTrimmedString(payload.version) ||
    toOptionalTrimmedString(payload.releaseTag) ||
    manifestHash.slice(0, 16);

  return {
    version,
    manifestHash,
    source: {
      type: 'bundles',
      bundles: normalizedBundles,
    },
  };
}

function resolveGitHubDownloadHeaders(options: {
  source: string;
  githubToken?: string;
  preferBinary?: boolean;
}): Record<string, string> | undefined {
  const githubToken = toOptionalTrimmedString(options.githubToken);
  if (!githubToken) {
    return undefined;
  }

  const source = options.source.toLowerCase();
  const isGithubHost = source.includes('api.github.com') || source.includes('github.com');
  if (!isGithubHost) {
    return undefined;
  }

  return {
    Authorization: `Bearer ${githubToken}`,
    Accept: options.preferBinary ? 'application/octet-stream' : 'application/json',
    'User-Agent': 'aglit-action-tools-updater',
  };
}

function rewriteManifestAssetReference(
  value: string | undefined,
  assetApiUrlByName?: Record<string, string>
): string | undefined {
  const trimmed = toOptionalTrimmedString(value);
  if (!trimmed || !assetApiUrlByName) {
    return trimmed;
  }

  const sanitized = trimmed.split('?')[0]?.split('#')[0] || trimmed;
  const basename = path.posix.basename(sanitized);
  const mappedUrl = toOptionalTrimmedString(assetApiUrlByName[basename]);
  return mappedUrl || trimmed;
}

function rewriteManifestAssetReferences(options: {
  payload: ActionToolsUpdateManifest;
  assetApiUrlByName?: Record<string, string>;
}): ActionToolsUpdateManifest {
  if (!options.assetApiUrlByName) {
    return options.payload;
  }

  const payload = options.payload;

  if (payload.archive && typeof payload.archive === 'object') {
    payload.archive.url =
      rewriteManifestAssetReference(payload.archive.url, options.assetApiUrlByName) ||
      payload.archive.url;
  }

  if (Array.isArray(payload.bundles)) {
    for (const bundle of payload.bundles) {
      if (!bundle || typeof bundle !== 'object') {
        continue;
      }
      bundle.url =
        rewriteManifestAssetReference(bundle.url, options.assetApiUrlByName) || bundle.url;
    }
  }

  if (payload.packages && typeof payload.packages === 'object') {
    for (const packageId of ACTION_TOOL_PACKAGE_IDS) {
      const entry = payload.packages[packageId];
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      entry.url = rewriteManifestAssetReference(entry.url, options.assetApiUrlByName) || entry.url;
    }
  }

  return payload;
}

async function resolveManifestReference(
  config: ActionToolsAutoUpdateConfig
): Promise<ResolvedManifestReference | null> {
  const directManifestUrl = toOptionalTrimmedString(config.manifestUrl);
  if (directManifestUrl) {
    return {
      manifestUrl: directManifestUrl,
    };
  }

  const repoSlug = parseRepoSlug(config.githubRepo);
  if (!repoSlug) {
    return null;
  }

  const apiUrl = `https://api.github.com/repos/${repoSlug}/releases/latest`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'aglit-action-tools-updater',
  };
  const githubToken = toOptionalTrimmedString(config.githubToken);
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  const response = await fetch(apiUrl, {
    method: 'GET',
    headers,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      body ||
        `Failed to fetch GitHub releases for ${repoSlug} (${response.status} ${response.statusText})`
    );
  }

  const payload = (await response.json()) as {
    assets?: Array<{ name?: string; browser_download_url?: string; url?: string }>;
  };

  const expectedAsset =
    toOptionalTrimmedString(config.githubManifestAssetName) || DEFAULT_GITHUB_MANIFEST_ASSET;
  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  const asset = assets.find(candidate => toOptionalTrimmedString(candidate.name) === expectedAsset);

  const manifestUrl =
    toOptionalTrimmedString(asset?.url) || toOptionalTrimmedString(asset?.browser_download_url);
  if (!manifestUrl) {
    throw new Error(`GitHub release for ${repoSlug} does not contain asset "${expectedAsset}".`);
  }

  const assetApiUrlByName: Record<string, string> = {};
  for (const candidate of assets) {
    const assetName = toOptionalTrimmedString(candidate.name);
    const assetUrl = toOptionalTrimmedString(candidate.url);
    if (!assetName || !assetUrl) {
      continue;
    }
    assetApiUrlByName[assetName] = assetUrl;
  }

  return {
    manifestUrl,
    assetApiUrlByName: Object.keys(assetApiUrlByName).length > 0 ? assetApiUrlByName : undefined,
  };
}

async function loadManifest(options: {
  manifestReference: ResolvedManifestReference;
  githubToken?: string;
}): Promise<NormalizedActionToolsManifest> {
  const manifestUrl = options.manifestReference.manifestUrl;
  const headers: Record<string, string> = {
    Accept: manifestUrl.includes('/releases/assets/')
      ? 'application/octet-stream'
      : 'application/json',
    'User-Agent': 'aglit-action-tools-updater',
  };
  const authHeaders = resolveGitHubDownloadHeaders({
    source: manifestUrl,
    githubToken: options.githubToken,
    preferBinary: manifestUrl.includes('/releases/assets/'),
  });

  const rawManifestBytes = await readBytesFromSource({
    source: manifestUrl,
    maxBytes: MAX_MANIFEST_BYTES,
    headers: authHeaders ? { ...headers, ...authHeaders } : headers,
  });

  let payload: ActionToolsUpdateManifest;
  try {
    payload = JSON.parse(rawManifestBytes.toString('utf8')) as ActionToolsUpdateManifest;
  } catch (error) {
    throw new Error(
      `Failed to parse action-tools manifest JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const rewrittenPayload = rewriteManifestAssetReferences({
    payload,
    assetApiUrlByName: options.manifestReference.assetApiUrlByName,
  });

  return normalizeManifestPayload(rewrittenPayload, manifestUrl);
}

async function applyArchiveSource(options: {
  archive: ActionToolsArchiveEntry;
  manifestUrl: string;
  userDataPath: string;
  githubToken?: string;
}): Promise<ActionToolPackageId[]> {
  const actionToolsRoot = path.join(options.userDataPath, ACTION_TOOLS_ROOT_DIR);
  const stagingRoot = path.join(actionToolsRoot, UPDATE_STATE_DIR);
  const archiveSource = resolveSourceFromReference(options.archive.url, options.manifestUrl);
  const archiveHeaders = resolveGitHubDownloadHeaders({
    source: archiveSource,
    githubToken: options.githubToken,
    preferBinary: archiveSource.includes('/releases/assets/'),
  });
  const downloadedArchive = await readBytesFromSource({
    source: archiveSource,
    maxBytes: MAX_ARCHIVE_BYTES,
    headers: archiveHeaders,
  });

  const expectedSha = normalizeExpectedSha(options.archive.sha256);
  if (expectedSha) {
    const actualSha = resolveSha256Hex(downloadedArchive);
    if (actualSha !== expectedSha) {
      throw new Error(
        `Archive SHA256 mismatch for ${archiveSource}. Expected ${expectedSha}, received ${actualSha}.`
      );
    }
  }

  const extractionRoot = path.join(
    stagingRoot,
    `extract-archive-${Date.now()}-${randomUUID().slice(0, 8)}`
  );
  await fs.rm(extractionRoot, { recursive: true, force: true });
  await fs.mkdir(extractionRoot, { recursive: true });

  try {
    await extractZipToDirectory(downloadedArchive, extractionRoot);

    const packageIds =
      Array.isArray(options.archive.packageIds) && options.archive.packageIds.length > 0
        ? options.archive.packageIds
        : [...ACTION_TOOL_PACKAGE_IDS];

    const appliedPackages: ActionToolPackageId[] = [];

    for (const packageId of packageIds) {
      const sourcePackageRoot = await resolveExtractedPackageRoot({
        extractionRoot,
        packageId,
        archiveRootDir: options.archive.rootDir,
      });
      if (!sourcePackageRoot) {
        const tree = await summarizeDirectoryTree(extractionRoot);
        throw new Error(
          `Archive payload is missing package root for ${packageId}. Extracted tree:\n${tree}`
        );
      }

      const targetPackageRoot = path.join(actionToolsRoot, packageId);
      await verifyActionToolsPackageImports(sourcePackageRoot, `${packageId} (archive)`);
      await refreshInstalledPackage(sourcePackageRoot, targetPackageRoot, options.manifestUrl);
      appliedPackages.push(packageId);
    }

    const sourceBinRoot = path.join(
      extractionRoot,
      options.archive.rootDir || '',
      ACTION_TOOLS_BIN_DIR
    );
    if (await pathExists(sourceBinRoot)) {
      const targetBinRoot = path.join(actionToolsRoot, ACTION_TOOLS_BIN_DIR);
      await refreshInstalledPackage(sourceBinRoot, targetBinRoot, options.manifestUrl);
    }

    return appliedPackages;
  } finally {
    await fs.rm(extractionRoot, { recursive: true, force: true });
  }
}

async function applyBundleSources(options: {
  bundles: ActionToolsBundleEntry[];
  manifestUrl: string;
  userDataPath: string;
  githubToken?: string;
}): Promise<ActionToolPackageId[]> {
  const actionToolsRoot = path.join(options.userDataPath, ACTION_TOOLS_ROOT_DIR);
  const stagingRoot = path.join(actionToolsRoot, UPDATE_STATE_DIR);
  await fs.mkdir(stagingRoot, { recursive: true });

  const appliedPackages: ActionToolPackageId[] = [];

  for (const bundle of options.bundles) {
    const sourceUrl = resolveSourceFromReference(bundle.url, options.manifestUrl);
    const bundleHeaders = resolveGitHubDownloadHeaders({
      source: sourceUrl,
      githubToken: options.githubToken,
      preferBinary: sourceUrl.includes('/releases/assets/'),
    });
    const downloadedBundle = await readBytesFromSource({
      source: sourceUrl,
      maxBytes: MAX_ARCHIVE_BYTES,
      headers: bundleHeaders,
    });

    const expectedSha = normalizeExpectedSha(bundle.sha256);
    if (expectedSha) {
      const actualSha = resolveSha256Hex(downloadedBundle);
      if (actualSha !== expectedSha) {
        throw new Error(
          `Bundle SHA256 mismatch for ${bundle.packageId}. Expected ${expectedSha}, received ${actualSha}.`
        );
      }
    }

    const extractionRoot = path.join(
      stagingRoot,
      `extract-${bundle.packageId}-${Date.now()}-${randomUUID().slice(0, 8)}`
    );
    await fs.rm(extractionRoot, { recursive: true, force: true });
    await fs.mkdir(extractionRoot, { recursive: true });

    try {
      await extractZipToDirectory(downloadedBundle, extractionRoot);
      const sourcePackageRoot = await resolveExtractedPackageRoot({
        extractionRoot,
        packageId: bundle.packageId,
      });

      if (!sourcePackageRoot) {
        const tree = await summarizeDirectoryTree(extractionRoot);
        throw new Error(
          `Bundle payload is missing package root for ${bundle.packageId}. Extracted tree:\n${tree}`
        );
      }

      const targetPackageRoot = path.join(actionToolsRoot, bundle.packageId);
      await verifyActionToolsPackageImports(sourcePackageRoot, `${bundle.packageId} (bundle)`);
      await refreshInstalledPackage(sourcePackageRoot, targetPackageRoot, options.manifestUrl);
      appliedPackages.push(bundle.packageId);
    } finally {
      await fs.rm(extractionRoot, { recursive: true, force: true });
    }
  }

  return appliedPackages;
}

function ensureConfigEnabled(config: ActionToolsAutoUpdateConfig): boolean {
  if (!config.enabled) {
    return false;
  }

  const hasManifestUrl = Boolean(toOptionalTrimmedString(config.manifestUrl));
  const hasGithubRepo = Boolean(parseRepoSlug(config.githubRepo));
  return hasManifestUrl || hasGithubRepo;
}

export async function runActionToolsBundleAutoUpdateOnce(
  context: ActionToolsAutoUpdateRunContext,
  options: { force?: boolean } = {}
): Promise<ActionToolsAutoUpdateRunResult> {
  const actionToolsRoot = path.join(context.userDataPath, ACTION_TOOLS_ROOT_DIR);
  const statePath = path.join(actionToolsRoot, UPDATE_STATE_DIR, UPDATE_STATE_FILE);
  const markerPath = path.join(actionToolsRoot, REMOTE_UPDATE_MARKER_FILE);
  const state = await readState(statePath);

  if (!ensureConfigEnabled(context.config)) {
    return {
      ran: false,
      applied: false,
      skippedReason: context.config.enabled ? 'misconfigured' : 'disabled',
      appliedPackages: [],
    };
  }

  const manifestReference = await resolveManifestReference(context.config);
  if (!manifestReference) {
    return {
      ran: false,
      applied: false,
      skippedReason: 'misconfigured',
      appliedPackages: [],
    };
  }
  const manifestUrl = manifestReference.manifestUrl;

  const normalizedManifest = await loadManifest({
    manifestReference,
    githubToken: context.config.githubToken,
  });

  const unchanged =
    !options.force &&
    state.lastAppliedManifestHash === normalizedManifest.manifestHash &&
    state.lastAppliedVersion === normalizedManifest.version;
  if (unchanged) {
    const nowIso = new Date().toISOString();
    await writeState(statePath, {
      ...state,
      lastCheckedAt: nowIso,
      lastManifestUrl: manifestUrl,
      lastError: undefined,
    });
    return {
      ran: true,
      applied: false,
      skippedReason: 'unchanged',
      version: normalizedManifest.version,
      manifestUrl,
      appliedPackages: [],
    };
  }

  let appliedPackages: ActionToolPackageId[];
  try {
    appliedPackages =
    normalizedManifest.source.type === 'archive'
      ? await applyArchiveSource({
          archive: normalizedManifest.source.archive,
          manifestUrl,
          userDataPath: context.userDataPath,
          githubToken: context.config.githubToken,
        })
      : await applyBundleSources({
          bundles: normalizedManifest.source.bundles,
          manifestUrl,
          userDataPath: context.userDataPath,
          githubToken: context.config.githubToken,
        });

  } catch (error) {
    // A preceding package may already have activated before a later conflict or
    // I/O failure. Reload its schema with its entry bytes, but never mark the
    // complete manifest applied. Each activated package retains its backup.
    if (context.onToolsUpdated) {
      await context.onToolsUpdated().catch(refreshError => {
        console.warn('[ACTION-TOOLS][AUTO-UPDATE] Partial update cache refresh failed:', refreshError);
      });
    }
    throw error;
  }

  const nowIso = new Date().toISOString();
  await fs.mkdir(path.dirname(markerPath), { recursive: true });
  await fs.writeFile(
    markerPath,
    `${JSON.stringify(
      {
        version: normalizedManifest.version,
        manifestHash: normalizedManifest.manifestHash,
        manifestUrl,
        appliedAt: nowIso,
        packages: appliedPackages,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  await writeState(statePath, {
    lastCheckedAt: nowIso,
    lastAppliedAt: nowIso,
    lastAppliedVersion: normalizedManifest.version,
    lastAppliedManifestHash: normalizedManifest.manifestHash,
    lastManifestUrl: manifestUrl,
    lastError: undefined,
  });

  if (context.onToolsUpdated) {
    await context.onToolsUpdated();
  }

  return {
    ran: true,
    applied: true,
    version: normalizedManifest.version,
    manifestUrl,
    appliedPackages,
  };
}

export function resolveActionToolsAutoUpdateConfigFromEnv(): ActionToolsAutoUpdateConfig {
  const explicitEnabled = parseBooleanEnv(process.env.AGLIT_ACTION_TOOLS_AUTO_UPDATE_ENABLED);
  const manifestUrl = toOptionalTrimmedString(process.env.AGLIT_ACTION_TOOLS_UPDATE_MANIFEST_URL);
  const githubRepo = toOptionalTrimmedString(process.env.AGLIT_ACTION_TOOLS_UPDATE_GITHUB_REPO);
  const githubRepoUrl = toOptionalTrimmedString(
    process.env.AGLIT_ACTION_TOOLS_UPDATE_GITHUB_REPO_URL
  );

  const enabled = explicitEnabled ?? Boolean(manifestUrl || githubRepo || githubRepoUrl);

  const intervalMs = Math.max(
    MIN_UPDATE_INTERVAL_MS,
    parsePositiveInteger(process.env.AGLIT_ACTION_TOOLS_AUTO_UPDATE_INTERVAL_MS) ||
      DEFAULT_UPDATE_INTERVAL_MS
  );

  const githubToken =
    toOptionalTrimmedString(process.env.AGLIT_ACTION_TOOLS_UPDATE_GITHUB_TOKEN) ||
    toOptionalTrimmedString(process.env.GITHUB_TOKEN);

  return {
    enabled,
    intervalMs,
    manifestUrl,
    githubRepo: githubRepo || githubRepoUrl || DEFAULT_GITHUB_REPO,
    githubManifestAssetName:
      toOptionalTrimmedString(process.env.AGLIT_ACTION_TOOLS_UPDATE_GITHUB_MANIFEST_ASSET) ||
      DEFAULT_GITHUB_MANIFEST_ASSET,
    ...(githubToken ? { githubToken } : {}),
  };
}

export function startActionToolsBundleAutoUpdateJob(options: {
  storageManager: FileStorageManager;
  localToolsProviderService: LocalToolsProviderService;
  toolsProviderService: ToolsProviderService;
  config?: Partial<ActionToolsAutoUpdateConfig>;
}): () => void {
  const baseConfig = resolveActionToolsAutoUpdateConfigFromEnv();
  const config: ActionToolsAutoUpdateConfig = {
    ...baseConfig,
    ...options.config,
    githubManifestAssetName:
      options.config?.githubManifestAssetName || baseConfig.githubManifestAssetName,
  };

  if (!ensureConfigEnabled(config)) {
    console.log('[ACTION-TOOLS][AUTO-UPDATE] Disabled or misconfigured; skipping startup.');
    return () => {
      // no-op
    };
  }

  const userDataPath = options.storageManager.userDataPath;

  let closed = false;
  let running = false;

  const tick = async (force: boolean = false) => {
    if (closed || running) {
      return;
    }
    running = true;
    try {
      const result = await runActionToolsBundleAutoUpdateOnce(
        {
          userDataPath,
          config,
          onToolsUpdated: async () => {
            options.localToolsProviderService.reloadActionToolRoots('remote-update');
            await options.toolsProviderService.refreshToolCache();
          },
        },
        { force }
      );

      if (result.applied) {
        console.log(
          `[ACTION-TOOLS][AUTO-UPDATE] Applied version ${result.version} (${result.appliedPackages.join(', ')})`
        );
      } else if (result.ran && result.skippedReason === 'unchanged') {
        console.log('[ACTION-TOOLS][AUTO-UPDATE] Checked manifest; no updates found.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[ACTION-TOOLS][AUTO-UPDATE] Update tick failed:', message);
      const statePath = path.join(
        userDataPath,
        ACTION_TOOLS_ROOT_DIR,
        UPDATE_STATE_DIR,
        UPDATE_STATE_FILE
      );
      const currentState = await readState(statePath);
      await writeState(statePath, {
        ...currentState,
        lastCheckedAt: new Date().toISOString(),
        lastError: message,
      }).catch(() => {
        // Non-fatal write failure.
      });
    } finally {
      running = false;
    }
  };

  void tick();

  const timer = setInterval(() => {
    void tick();
  }, config.intervalMs);

  return () => {
    closed = true;
    clearInterval(timer);
  };
}
