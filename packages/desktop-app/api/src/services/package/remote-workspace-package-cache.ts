import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

import { downloadWorkspaceZip } from './workspace-zip-download';
import { extractWorkspaceZip } from './workspace-zip-artifact';
export { createRemotePackageArtifactZip } from './workspace-zip-artifact';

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

export async function resolveRemoteZipPackageRoots(options: {
  userDataPath: string;
  reference: RemoteZipReference;
  publicApiBaseUrl: string;
  accessToken?: string | null;
}): Promise<{ packageRoot: string; defaultsRoot: string; sourceUrl: string } | null> {
  const sourceUrl =
    toTrimmedString(options.reference.sourceReference) ||
    toTrimmedString(options.reference.sourcePath);
  if (!sourceUrl) {
    return null;
  }

  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(options.reference.id)) {
    throw new Error('Workspace ZIP reference has an unsafe cache identifier.');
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

  const { buffer: zipBuffer } = await downloadWorkspaceZip({
    sourceUrl,
    publicApiBaseUrl: options.publicApiBaseUrl,
    accessToken: options.accessToken,
  });
  const tempDir = `${baseDir}.tmp-${Date.now()}-${randomUUID().slice(0, 8)}`;

  // Extraction creates its destination exclusively. Only the containing cache
  // directory is created here so first downloads into empty user data succeed.
  await ensureDir(path.dirname(tempDir));
  const userDataRoot = await fs.realpath(options.userDataPath);
  const cacheParent = await fs.realpath(path.dirname(tempDir));
  if (!cacheParent.startsWith(`${userDataRoot}${path.sep}`)) {
    throw new Error('Workspace ZIP cache directory leaves user data.');
  }

  try {
    await extractWorkspaceZip(zipBuffer, tempDir);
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
