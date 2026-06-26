import { PathManager } from './path-manager';
import fs from 'fs';
import path from 'path';

/**
 * Resolve the directory that contains the built desktop app frontend (index.html + assets).
 *
 * The build artifacts can live in different places depending on whether we're running from the
 * TypeScript sources, the compiled dist directory, or a packaged Electron bundle. This helper
 * normalises that lookup so remote access routes can reliably serve the chat UI assets.
 */
export function resolveDesktopDistDir(htmlCandidates: string[] = ['index.html']): string {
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

  const workspaceRoot =
    typeof PathManager.findWorkspaceRoot === 'function' ? PathManager.findWorkspaceRoot() : null;
  const appInstallPath =
    typeof PathManager.getAppInstallationPath === 'function'
      ? PathManager.getAppInstallationPath()
      : null;
  const electronResourcesPath =
    typeof (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath === 'string'
      ? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      : null;
  const cwd = process.cwd();
  const isPackagedRuntime =
    process.env.AGLIT_IS_PACKAGED === '1' ||
    (typeof appInstallPath === 'string' && appInstallPath.includes('.app/Contents/Resources')) ||
    (typeof electronResourcesPath === 'string' &&
      electronResourcesPath.includes('.app/Contents/Resources'));

  // Explicit override for development / testing
  // Try the env var as-is first, then also try it relative to workspace root
  // (in case it's specified as a workspace-relative path like "packages/desktop-app/dist-dev")
  addCandidate(process.env.AGLIT_DESKTOP_DIST_DIR ?? null);
  if (process.env.AGLIT_DESKTOP_DIST_DIR && workspaceRoot) {
    addCandidate(path.join(workspaceRoot, process.env.AGLIT_DESKTOP_DIST_DIR));
  }

  if (isPackagedRuntime) {
    // Managed fast rollouts patch unpacked dist without rewriting app.asar.
    addCandidate(electronResourcesPath ? path.join(electronResourcesPath, 'app', 'dist') : null);
    addCandidate(
      electronResourcesPath ? path.join(electronResourcesPath, 'app.asar.unpacked', 'dist') : null
    );
    addCandidate(electronResourcesPath ? path.join(electronResourcesPath, 'app.asar', 'dist') : null);
    addCandidate(appInstallPath ? path.join(appInstallPath, 'app.asar.unpacked', 'dist') : null);
    addCandidate(appInstallPath ? path.join(appInstallPath, 'app.asar', 'dist') : null);
    addCandidate(appInstallPath ? path.join(appInstallPath, 'packages/desktop-app/dist') : null);
    addCandidate(appInstallPath ? path.join(appInstallPath, 'dist') : null);
  }

  // Workspace dist should take precedence during development
  // Check dist-dev first for local development, then dist for production builds
  addCandidate(workspaceRoot ? path.join(workspaceRoot, 'packages/desktop-app/dist-dev') : null);
  addCandidate(workspaceRoot ? path.join(workspaceRoot, 'packages/desktop-app/dist') : null);

  // When executed from compiled JS (dist-electron/...), this points at packages/desktop-app/dist-dev or dist.
  addCandidate(path.join(__dirname, '../../../dist-dev'));
  addCandidate(path.join(__dirname, '../../../dist'));
  // When executed directly from TypeScript (src/...), this reaches packages/desktop-app/dist-dev or dist.
  addCandidate(path.join(__dirname, '../../dist-dev'));
  addCandidate(path.join(__dirname, '../../dist'));

  if (!isPackagedRuntime) {
    addCandidate(appInstallPath ? path.join(appInstallPath, 'packages/desktop-app/dist') : null);
    addCandidate(appInstallPath ? path.join(appInstallPath, 'dist') : null);
  }
  addCandidate(path.join(cwd, 'packages/desktop-app/dist-dev'));
  addCandidate(path.join(cwd, 'packages/desktop-app/dist'));
  addCandidate(path.join(cwd, 'dist-dev'));
  addCandidate(path.join(cwd, 'dist'));

  for (const candidate of candidates) {
    try {
      let matchedHtmlPath: string | null = null;
      for (const htmlFile of htmlCandidates) {
        const htmlPath = path.join(candidate, htmlFile);
        if (!fs.existsSync(htmlPath)) {
          continue;
        }
        const stats = fs.statSync(htmlPath);
        if (!stats.isFile() || stats.size === 0) {
          if (process.env.AGLIT_DEBUG_DIST_RESOLVER === '1') {
            console.warn('⚠️ [DistResolver] Skipping empty desktop HTML file:', htmlPath);
          }
          continue;
        }
        matchedHtmlPath = htmlPath;
        break;
      }
      if (!matchedHtmlPath) {
        continue;
      }
      if (process.env.AGLIT_DEBUG_DIST_RESOLVER === '1') {
        console.log('🔍 [DistResolver] Using desktop dist directory:', candidate, {
          htmlPath: matchedHtmlPath,
        });
      }
      if (!fs.existsSync(matchedHtmlPath)) {
      }
      return candidate;
    } catch (error) {
      console.warn('⚠️ [DistResolver] Failed to check candidate path:', candidate, error);
    }
  }

  const fallback = path.join(__dirname, '../../../dist');
  console.warn(
    '⚠️ [DistResolver] Falling back to default dist directory. Frontend assets may be missing.',
    { fallback, candidates }
  );
  return fallback;
}

export function resolveDesktopIndexHtmlPath(): string {
  return path.join(resolveDesktopDistDir(), 'index.html');
}

export function resolveDesktopHtmlPath(htmlCandidates: string[] = ['index.html']): string {
  const distDir = resolveDesktopDistDir(htmlCandidates);
  for (const htmlFile of htmlCandidates) {
    const htmlPath = path.join(distDir, htmlFile);
    if (fs.existsSync(htmlPath)) {
      return htmlPath;
    }
  }
  return path.join(distDir, htmlCandidates[0] ?? 'index.html');
}
