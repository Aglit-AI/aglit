import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

import AdmZip from 'adm-zip';

type RemoteZipReference = {
  id: string;
  slug?: string;
  sourceReference?: string;
  sourcePath?: string;
  contentHash?: string;
  version?: string;
};

const REMOTE_ZIP_CACHE_ROOT = path.join('workspaces', 'remote-zips');
const READY_MARKER = '.ready';
const REMOTE_ZIP_FETCH_TIMEOUT_MS = 5_000;

function toTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hashCacheToken(reference: RemoteZipReference, sourceUrl: string): string {
  const stableToken =
    toTrimmedString(reference.contentHash) ||
    toTrimmedString(reference.version) ||
    createHash('sha256').update(sourceUrl).digest('hex');
  return stableToken.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function ensureDir(targetPath: string): Promise<void> {
  await fs.mkdir(targetPath, { recursive: true });
}

async function findExtractedPackageRoots(
  extractionRoot: string
): Promise<{ packageRoot: string; defaultsRoot: string } | null> {
  const directDefaults = path.join(extractionRoot, 'defaults');
  if (await pathExists(path.join(directDefaults, 'metadata.json'))) {
    return {
      packageRoot: extractionRoot,
      defaultsRoot: directDefaults,
    };
  }

  const directMetadata = path.join(extractionRoot, 'metadata.json');
  const directAgents = path.join(extractionRoot, 'agents', 'user-agents.json');
  if ((await pathExists(directMetadata)) && (await pathExists(directAgents))) {
    return {
      packageRoot: extractionRoot,
      defaultsRoot: extractionRoot,
    };
  }

  const children = await fs.readdir(extractionRoot, { withFileTypes: true });
  for (const child of children) {
    if (!child.isDirectory()) {
      continue;
    }
    const candidateRoot = path.join(extractionRoot, child.name);
    const nestedDefaults = path.join(candidateRoot, 'defaults');
    if (await pathExists(path.join(nestedDefaults, 'metadata.json'))) {
      return {
        packageRoot: candidateRoot,
        defaultsRoot: nestedDefaults,
      };
    }
    if (
      (await pathExists(path.join(candidateRoot, 'metadata.json'))) &&
      (await pathExists(path.join(candidateRoot, 'agents', 'user-agents.json')))
    ) {
      return {
        packageRoot: candidateRoot,
        defaultsRoot: candidateRoot,
      };
    }
  }

  return null;
}

async function extractZipToDirectory(zipBuffer: Buffer, targetDir: string): Promise<void> {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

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
      await ensureDir(destination);
      continue;
    }

    await ensureDir(path.dirname(destination));
    await fs.writeFile(destination, entry.getData());
  }
}

export async function createRemotePackageArtifactZip(options: {
  packageRoot: string;
  defaultsRoot: string;
}): Promise<Buffer> {
  const zip = new AdmZip();
  const defaultsRoot = path.resolve(options.defaultsRoot);
  const packageJsonPath = path.resolve(options.packageRoot, 'package.json');

  if (await pathExists(packageJsonPath)) {
    zip.addLocalFile(packageJsonPath);
  }

  zip.addLocalFolder(defaultsRoot, 'defaults');
  return zip.toBuffer();
}

export async function resolveRemoteZipPackageRoots(options: {
  userDataPath: string;
  reference: RemoteZipReference;
  accessToken?: string | null;
}): Promise<{ packageRoot: string; defaultsRoot: string; sourceUrl: string } | null> {
  const sourceUrl =
    toTrimmedString(options.reference.sourceReference) ||
    toTrimmedString(options.reference.sourcePath);
  if (!sourceUrl) {
    return null;
  }

  const cacheToken = hashCacheToken(options.reference, sourceUrl);
  const baseDir = path.join(
    options.userDataPath,
    REMOTE_ZIP_CACHE_ROOT,
    options.reference.id,
    cacheToken
  );
  const readyMarkerPath = path.join(baseDir, READY_MARKER);
  if (await pathExists(readyMarkerPath)) {
    const roots = await findExtractedPackageRoots(baseDir);
    if (roots) {
      return {
        ...roots,
        sourceUrl,
      };
    }
  }

  const headers = new Headers();
  if (options.accessToken) {
    headers.set('Authorization', `Bearer ${options.accessToken}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REMOTE_ZIP_FETCH_TIMEOUT_MS);
  timeout.unref?.();
  let response: Response;
  try {
    response = await fetch(sourceUrl, { method: 'GET', headers, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(
        `Timed out downloading remote workspace package ZIP after ${REMOTE_ZIP_FETCH_TIMEOUT_MS}ms.`
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(
      bodyText ||
        `Failed to download remote workspace package ZIP (${response.status} ${response.statusText}).`
    );
  }

  const zipBuffer = Buffer.from(await response.arrayBuffer());
  const tempDir = `${baseDir}.tmp-${Date.now()}-${randomUUID().slice(0, 8)}`;

  await fs.rm(tempDir, { recursive: true, force: true });
  await ensureDir(tempDir);

  try {
    await extractZipToDirectory(zipBuffer, tempDir);
    const roots = await findExtractedPackageRoots(tempDir);
    if (!roots) {
      throw new Error('Remote workspace package ZIP is missing defaults metadata.');
    }

    await fs.writeFile(
      readyMarkerPath.replace(baseDir, tempDir),
      JSON.stringify(
        {
          downloadedAt: new Date().toISOString(),
          sourceUrl,
          version: toTrimmedString(options.reference.version) || undefined,
          contentHash: toTrimmedString(options.reference.contentHash) || undefined,
        },
        null,
        2
      ),
      'utf8'
    );

    await ensureDir(path.dirname(baseDir));
    await fs.rm(baseDir, { recursive: true, force: true });
    await fs.rename(tempDir, baseDir);

    const finalRoots = await findExtractedPackageRoots(baseDir);
    if (!finalRoots) {
      throw new Error('Failed to resolve extracted remote workspace package roots.');
    }

    return {
      ...finalRoots,
      sourceUrl,
    };
  } catch (error) {
    await fs.rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}
