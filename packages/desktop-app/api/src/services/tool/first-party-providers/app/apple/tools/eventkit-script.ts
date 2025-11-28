import { PathManager } from '../../../../../../utils/path-manager';
import * as fs from 'fs';
import * as path from 'path';

const SCRIPT_NAME = 'eventkit_calendar.py';

function fileExists(candidate: string | null | undefined): candidate is string {
  if (!candidate) {
    return false;
  }

  try {
    return fs.existsSync(candidate);
  } catch {
    return false;
  }
}

function safeGetAppInstallationPath(): string | null {
  try {
    return PathManager.getAppInstallationPath();
  } catch {
    return null;
  }
}

function getUserScriptPath(): string {
  const userDataPath = PathManager.getUserDataPath();
  return path.join(userDataPath, 'services', 'scripts', SCRIPT_NAME);
}

function getCandidateSources(): string[] {
  const candidates: string[] = [];
  const dir = __dirname;
  const cwd = process.cwd();
  const appInstallPath = safeGetAppInstallationPath();
  const resourcesPath = typeof process.resourcesPath === 'string' ? process.resourcesPath : null;

  // Candidates relative to the current module (covers src/ and dist/ layouts)
  candidates.push(
    path.resolve(dir, '../../../../../scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../../../../scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../../../../../scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../../scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../../../dist', 'scripts', SCRIPT_NAME),
    path.resolve(dir, '../../../../../dist', 'services', 'scripts', SCRIPT_NAME)
  );

  // Workspace / repository root candidates
  candidates.push(
    path.join(cwd, 'packages', 'desktop-app', 'api', 'scripts', SCRIPT_NAME),
    path.join(cwd, 'packages', 'scripts', SCRIPT_NAME),
    path.join(cwd, 'scripts', SCRIPT_NAME),
    path.join(cwd, 'dist', 'scripts', SCRIPT_NAME),
    path.join(cwd, 'dist', 'services', 'scripts', SCRIPT_NAME),
    path.join(cwd, 'node_modules', '@aglit-ai', 'api', 'dist', 'scripts', SCRIPT_NAME),
    path.join(cwd, 'node_modules', '@aglit-ai', 'api', 'dist', 'services', 'scripts', SCRIPT_NAME)
  );

  // App installation root (bundled Electron application)
  if (appInstallPath) {
    candidates.push(
      path.join(appInstallPath, 'packages', 'desktop-app', 'api', 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'packages', 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'dist', 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'dist', 'services', 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'node_modules', '@aglit-ai', 'api', 'dist', 'scripts', SCRIPT_NAME),
      path.join(
        appInstallPath,
        'node_modules',
        '@aglit-ai',
        'api',
        'dist',
        'services',
        'scripts',
        SCRIPT_NAME
      ),
      path.join(appInstallPath, 'app.asar', 'dist', 'scripts', SCRIPT_NAME),
      path.join(appInstallPath, 'app.asar', 'dist', 'services', 'scripts', SCRIPT_NAME)
    );
  }

  // Bundled resources path (available when running inside Electron)
  if (resourcesPath) {
    candidates.push(
      path.join(resourcesPath, 'services', 'scripts', SCRIPT_NAME),
      path.join(resourcesPath, 'scripts', SCRIPT_NAME),
      path.join(resourcesPath, 'app.asar', 'dist', 'scripts', SCRIPT_NAME),
      path.join(resourcesPath, 'app.asar', 'dist', 'services', 'scripts', SCRIPT_NAME)
    );
  }

  const unique = new Set<string>();
  const sanitized: string[] = [];

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    const normalized = path.normalize(candidate);
    if (unique.has(normalized)) {
      continue;
    }

    unique.add(normalized);
    sanitized.push(normalized);
  }

  return sanitized;
}

function findSourceScript(): string | null {
  const candidates = getCandidateSources();
  for (const candidate of candidates) {
    if (fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function syncScriptToUserData(source: string, target: string): boolean {
  try {
    const sourceBuffer = fs.readFileSync(source);
    let needsCopy = true;

    if (fileExists(target)) {
      try {
        const targetBuffer = fs.readFileSync(target);
        if (targetBuffer.equals(sourceBuffer)) {
          needsCopy = false;
        }
      } catch {
        needsCopy = true;
      }
    }

    if (needsCopy) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, sourceBuffer);
      fs.chmodSync(target, 0o755);
    }

    return true;
  } catch (error) {
    console.warn(
      `[EventKitScript] Failed to sync script to user data directory: ${error instanceof Error ? error.message : String(error)}`
    );
    return false;
  }
}

export function resolveEventkitScriptPath(): string {
  const envPath = process.env.CALENDAR_EVENTKIT_SCRIPT;
  if (envPath && fileExists(envPath)) {
    return envPath;
  }

  if (envPath && !fileExists(envPath)) {
    console.warn(
      `⚠️ [EventKitScript] CALENDAR_EVENTKIT_SCRIPT points to a missing file: ${envPath}`
    );
  }

  const userScriptPath = getUserScriptPath();

  if (fileExists(userScriptPath)) {
    return userScriptPath;
  }

  const sourceScript = findSourceScript();

  if (sourceScript) {
    const synced = syncScriptToUserData(sourceScript, userScriptPath);
    if (synced && fileExists(userScriptPath)) {
      return userScriptPath;
    }
    return sourceScript;
  }

  // Fall back to user path even if it does not exist so error reporting is clear
  return userScriptPath;
}
