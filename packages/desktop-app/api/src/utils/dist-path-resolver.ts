import { PathManager } from '@aglit-ai/types';
import fs from 'fs';
import path from 'path';

let cachedDistDir: string | null = null;

/**
 * Resolve the directory that contains the built desktop app frontend (index.html + assets).
 *
 * The build artifacts can live in different places depending on whether we're running from the
 * TypeScript sources, the compiled dist directory, or a packaged Electron bundle. This helper
 * normalises that lookup so remote access routes can reliably serve the chat UI assets.
 */
export function resolveDesktopDistDir(): string {
  if (cachedDistDir) {
    return cachedDistDir;
  }

  const seen = new Set<string>();
  const candidates: string[] = [];

  const addCandidate = (candidate: string | null | undefined) => {
    if (!candidate) {
      return;
    }
    const resolved = path.resolve(candidate);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      candidates.push(resolved);
    }
  };

  // When executed from compiled JS (dist/routers/...), this points at packages/desktop-app/dist.
  addCandidate(path.join(__dirname, '../../../dist'));
  // When executed directly from TypeScript (src/routers/...), this reaches packages/desktop-app/dist.
  addCandidate(path.join(__dirname, '../../dist'));

  const workspaceRoot =
    typeof PathManager.findWorkspaceRoot === 'function' ? PathManager.findWorkspaceRoot() : null;
  const appInstallPath =
    typeof PathManager.getAppInstallationPath === 'function'
      ? PathManager.getAppInstallationPath()
      : null;
  const cwd = process.cwd();

  addCandidate(workspaceRoot ? path.join(workspaceRoot, 'packages/desktop-app/dist') : null);
  addCandidate(appInstallPath ? path.join(appInstallPath, 'packages/desktop-app/dist') : null);
  addCandidate(appInstallPath ? path.join(appInstallPath, 'dist') : null);
  addCandidate(path.join(cwd, 'packages/desktop-app/dist'));
  addCandidate(path.join(cwd, 'dist'));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, 'index.html'))) {
        cachedDistDir = candidate;
        return cachedDistDir;
      }
    } catch (error) {
      console.warn('⚠️ [DistResolver] Failed to check candidate path:', candidate, error);
    }
  }

  const fallback = path.join(__dirname, '../../../dist');
  console.warn(
    '⚠️ [DistResolver] Falling back to default dist directory. Frontend assets may be missing.',
    { fallback, candidates }
  );
  cachedDistDir = fallback;
  return cachedDistDir;
}

export function resolveDesktopIndexHtmlPath(): string {
  return path.join(resolveDesktopDistDir(), 'index.html');
}
