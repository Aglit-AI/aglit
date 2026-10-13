/**
 * macOS Window Management Service
 *
 * macOS implementation of IWindowManagementService using JavaScript for Automation (JXA).
 * Uses CGWindowListCopyWindowInfo for efficient window enumeration.
 */

import { execFile } from 'child_process';
import * as fsPromises from 'node:fs/promises';
import * as os from 'os';
import * as path from 'path';
import { singleton } from 'tsyringe';
import { promisify } from 'util';

import {
  ApplicationWindowInfo,
  EnumeratedWindow,
  IWindowManagementService,
  RunningApplicationInfo,
  WindowFilter,
  WindowIdentity,
} from './window-management-interface';
import { normalizeWindowIdInput, windowMatchesId } from './window-utils';

// Re-export types for backwards compatibility
export type {
  ApplicationWindowInfo,
  EnumeratedWindow,
  RunningApplicationInfo,
  WindowFilter,
  WindowIdentity,
} from './window-management-interface';

// Re-export tool category icons from @aglit-ai/types
// This centralizes all icon management (native app icons + tool category icons)
export {
  deriveToolIcon,
  resolveToolIcon,
  TOOL_CATEGORY_ICONS,
  TOOL_ICON_APP,
  TOOL_ICON_ASSET,
  TOOL_ICON_BROWSER,
  TOOL_ICON_CODE_DEBUGGER,
  TOOL_ICON_DEBUGGER,
  TOOL_ICON_DESKTOP,
  TOOL_ICON_FILE,
  TOOL_ICON_IMAGE,
  TOOL_ICON_SYSTEM,
  TOOL_ICON_TERMINAL,
} from '@aglit-ai/types';

const execFileAsync = promisify(execFile);
const VERBOSE_WINDOW_ENUMERATION_LOGS =
  process.env.AGLIT_VERBOSE_WINDOW_ENUMERATION_LOGS === 'true';
const windowVerboseLog: (...args: Parameters<typeof console.log>) => void =
  VERBOSE_WINDOW_ENUMERATION_LOGS ? (...args) => console.log(...args) : () => {};

// Keep window ordering fresh, but collapse bursty identical calls at startup so we
// don't spawn multiple concurrent osascript processes for the same query.
const WINDOW_CACHE_TTL_MS = 500;
const windowCache = new Map<string, { timestamp: number; data: EnumeratedWindow[] }>();
const pendingEnumerations = new Map<string, Promise<EnumeratedWindow[]>>();

const INTERNAL_DESKTOP_HOST_WINDOW_TITLES = new Set(['aglit remote desktop host']);

/**
 * Electron keeps hidden infrastructure renderers in the same process and bundle as the
 * user-facing app. CGWindowList can briefly report those renderers as ordinary layer-0
 * windows during startup, so app-level desktop actions must exclude them explicitly.
 */
export function isInternalDesktopHostWindow(window: Pick<EnumeratedWindow, 'title'>): boolean {
  const normalizedTitle = window.title?.trim().toLowerCase() ?? '';
  return INTERNAL_DESKTOP_HOST_WINDOW_TITLES.has(normalizedTitle);
}

export function filterUserFacingMacWindows(windows: EnumeratedWindow[]): EnumeratedWindow[] {
  return windows.filter(window => !isInternalDesktopHostWindow(window));
}

const WINDOW_MANAGEMENT_JXA_SOURCE = `ObjC.import('Foundation')
ObjC.import('AppKit')
ObjC.import('ApplicationServices')

function normalized(value) {
    if (!value) { return null; }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

function getEnvJSON(name) {
    const env = $.NSProcessInfo.processInfo.environment;
    const wrappedName = ObjC.wrap(name);
    const value = env.objectForKey(wrappedName);
    return value ? ObjC.unwrap(value) : null;
}

function unwrapValue(nsValue) {
    if (!nsValue || nsValue.isNil && nsValue.isNil()) return null;
    return ObjC.unwrap(nsValue);
}

let filterJSON = getEnvJSON('AGLIT_WINDOW_FILTER') || '{}';
let filter = {};
try {
    filter = JSON.parse(filterJSON);
} catch (e) {
    filter = {};
}

let filterBundle = normalized(filter.appId);
let filterApp = normalized(filter.appName);
let includeOffScreen = filter.includeOffScreen === true;
if (!filterApp && filterBundle) {
    const parts = filterBundle.split('.');
    filterApp = parts[parts.length - 1];
}

function matchesFilter(appId, ownerName, title) {
    if (!filterBundle && !filterApp) { return true; }
    const bundleLower = appId ? appId.toLowerCase() : '';
    if (filterBundle && bundleLower) {
        if (bundleLower.indexOf(filterBundle) !== -1 || filterBundle.indexOf(bundleLower) !== -1) {
            return true;
        }
    }
    if (filterApp) {
        const ownerLower = (ownerName || '').toLowerCase();
        if (ownerLower.indexOf(filterApp) !== -1) {
            return true;
        }
        const titleLower = (title || '').toLowerCase();
        if (titleLower.indexOf(filterApp) !== -1) {
            return true;
        }
    }
    return !filterBundle && !filterApp;
}

// Use kCGWindowListOptionAll to include off-screen/minimized windows when requested
const baseOptions = includeOffScreen ? 0 : $.kCGWindowListOptionOnScreenOnly;
const options = baseOptions | $.kCGWindowListExcludeDesktopElements;
const windowInfoRef = $.CGWindowListCopyWindowInfo(options, $.kCGNullWindowID);
const windowArray = windowInfoRef ? ObjC.castRefToObject(windowInfoRef) : null;
const windowCount = windowArray ? windowArray.count : 0;
const results = [];

const workspace = $.NSWorkspace.sharedWorkspace;
const frontApp = workspace.frontmostApplication;
const frontPid = frontApp ? frontApp.processIdentifier : 0;
const pidBundleCache = {};

// LaunchServices can omit GUI applications from a headless managed runtime's
// bootstrap namespace. Resolve the actual process executable's bundle instead
// of treating a window title or owner label as an application identity.
function bundleIdFromProcess(pid) {
    try {
        const task = $.NSTask.alloc.init;
        const pipe = $.NSPipe.pipe;
        task.launchPath = '/bin/ps';
        task.arguments = ['-p', String(pid), '-o', 'comm='];
        task.standardOutput = pipe;
        task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
        task.launch;
        const data = pipe.fileHandleForReading.readDataToEndOfFile;
        task.waitUntilExit;
        if (task.terminationStatus !== 0) return '';
        const executable = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)).trim();
        const marker = executable.lastIndexOf('.app/Contents/MacOS/');
        if (marker < 0 || executable.charAt(0) !== '/') return '';
        const bundle = $.NSBundle.bundleWithPath(executable.slice(0, marker + 4));
        return bundle && bundle.bundleIdentifier ? ObjC.unwrap(bundle.bundleIdentifier) : '';
    } catch (e) { return ''; }
}

function getBundleId(pid) {
    const key = String(pid);
    if (pidBundleCache[key]) { return pidBundleCache[key]; }
    let appId = '';
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.bundleIdentifier) {
        appId = ObjC.unwrap(app.bundleIdentifier);
    }
    if (!appId) { appId = bundleIdFromProcess(pid); }
    pidBundleCache[key] = appId || '';
    return pidBundleCache[key];
}

for (let i = 0; i < windowCount; i++) {
    const dict = windowArray.objectAtIndex(i);
    const ownerName = unwrapValue(dict.objectForKey('kCGWindowOwnerName')) || '';
    const windowName = unwrapValue(dict.objectForKey('kCGWindowName')) || '';
    const pid = unwrapValue(dict.objectForKey('kCGWindowOwnerPID')) || 0;
    const appId = getBundleId(pid);

    if (!matchesFilter(appId, ownerName, windowName)) {
        continue;
    }

    const boundsDict = dict.objectForKey('kCGWindowBounds');
    const bounds = boundsDict ? {
        X: unwrapValue(boundsDict.objectForKey('X')) || 0,
        Y: unwrapValue(boundsDict.objectForKey('Y')) || 0,
        Width: unwrapValue(boundsDict.objectForKey('Width')) || 0,
        Height: unwrapValue(boundsDict.objectForKey('Height')) || 0
    } : { X: 0, Y: 0, Width: 0, Height: 0 };
    const windowNumber = unwrapValue(dict.objectForKey('kCGWindowNumber')) || 0;
    const isOnScreen = !!unwrapValue(dict.objectForKey('kCGWindowIsOnscreen'));
    const windowLayer = unwrapValue(dict.objectForKey('kCGWindowLayer')) || 0;
    const windowAlpha = unwrapValue(dict.objectForKey('kCGWindowAlpha'));
    const hasOwner = ownerName && ownerName.length > 0;
    const hasAppId = appId && appId.length > 0;
    const width = bounds.Width || 0;
    const height = bounds.Height || 0;

    if (!hasOwner && !hasAppId && !windowName) {
        continue;
    }

    // SecurityAgent presents keychain dialogs above ordinary app windows. Keep
    // those visible dialogs addressable by exact window ID so callers do not
    // need to fall back to unscoped desktop input to dismiss them.
    const isSecurityDialog = appId === 'com.apple.SecurityAgent' && isOnScreen;
    // Continue excluding other non-standard layers (e.g. Dock/menu artifacts).
    if (windowLayer !== 0 && !isSecurityDialog) {
        continue;
    }
    if (width <= 1 || height <= 1) {
        continue;
    }
    if (windowAlpha !== null && windowAlpha <= 0) {
        continue;
    }

    results.push({
        id: String(windowNumber),
        windowNumber: windowNumber,
        title: windowName,
        appName: ownerName,
        ownerName: ownerName,
        appId: appId,
        pid: pid,
        isOnScreen: isOnScreen,
        isFrontmost: pid === frontPid,
        windowLayer: windowLayer,
        windowAlpha: windowAlpha,
        bounds: {
            x: bounds.X || 0,
            y: bounds.Y || 0,
            width: bounds.Width || 0,
            height: bounds.Height || 0
        }
    });
}

JSON.stringify(results);
`;

const scriptPathCache: { path: string | null } = { path: null };

async function ensureWindowManagementScript(): Promise<string> {
  if (scriptPathCache.path) {
    try {
      await fsPromises.access(scriptPathCache.path);
      return scriptPathCache.path;
    } catch {
      scriptPathCache.path = null;
    }
  }

  const scriptPath = path.join(os.tmpdir(), `aglit-window-management-${process.pid}.js`);
  await fsPromises.writeFile(scriptPath, WINDOW_MANAGEMENT_JXA_SOURCE, { mode: 0o644 });
  scriptPathCache.path = scriptPath;
  return scriptPath;
}

export async function enumerateWindows(filter: WindowFilter = {}): Promise<EnumeratedWindow[]> {
  if (process.platform !== 'darwin') {
    return [];
  }
  return enumerateMacWindows(filter);
}

async function enumerateMacWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterKey = JSON.stringify(filter ?? {});
  const skipCache = Boolean(filter?.appId || filter?.appName);
  const cacheEnabled = WINDOW_CACHE_TTL_MS > 0 && !skipCache;
  if (cacheEnabled) {
    const now = Date.now();
    const cached = windowCache.get(filterKey);
    if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const pending = pendingEnumerations.get(filterKey);
  if (pending) {
    return pending;
  }

  windowVerboseLog('[WindowManagementService] Starting window enumeration for filter:', filter);
  const scriptPath = await ensureWindowManagementScript();

  const enumerationPromise = (async () => {
    try {
      const env = {
        ...process.env,
        AGLIT_WINDOW_FILTER: JSON.stringify(filter ?? {}),
      } as NodeJS.ProcessEnv;

      const execStart = performance.now();
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', scriptPath], {
        env,
        timeout: 8000,
        maxBuffer: 10 * 1024 * 1024,
      });
      const execTime = performance.now() - execStart;
      windowVerboseLog(
        `[WindowManagementService] osascript enumeration completed in ${execTime.toFixed(0)}ms`
      );

      const parsedWindows = stdout.trim().length ? (JSON.parse(stdout) as EnumeratedWindow[]) : [];
      const parsed = filterUserFacingMacWindows(parsedWindows);
      if (cacheEnabled) {
        windowCache.set(filterKey, { timestamp: Date.now(), data: parsed });
      }
      return parsed;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        console.error(
          '[WindowManagementService] Failed to invoke osascript. Ensure macOS Automation permissions are available.'
        );
      }
      const stderrText = error?.stderr?.toString?.()?.trim();
      if (stderrText) {
        console.error('[WindowManagementService] osascript stderr:', stderrText);
      }
      console.error('[WindowManagementService] JXA enumeration failed:', error);
      if (cacheEnabled) {
        const fallback = windowCache.get(filterKey);
        if (fallback) {
          console.warn(
            '[WindowManagementService] Using cached window metadata after enumeration failure'
          );
          return fallback.data;
        }
      }
      throw error;
    } finally {
      pendingEnumerations.delete(filterKey);
    }
  })();

  pendingEnumerations.set(filterKey, enumerationPromise);
  return enumerationPromise;
}

export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  const target = normalizeWindowIdInput(windowId);
  if (!target) {
    return null;
  }

  const includeOffScreen = options?.includeOffScreen ?? false;
  const filterKey = JSON.stringify({ includeOffScreen });
  const cached = windowCache.get(filterKey);
  const now = Date.now();

  if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
    const cachedWindow = cached.data.find(window => windowMatchesId(window, target));
    if (cachedWindow) {
      return cachedWindow;
    }
    windowCache.delete(filterKey);
  }

  const windows = await enumerateWindows({ includeOffScreen });
  return windows.find(window => windowMatchesId(window, target)) || null;
}

export async function getWindowIdentity(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<WindowIdentity | null> {
  const windowInfo = await getWindowById(windowId, options);
  if (!windowInfo) {
    return null;
  }
  const appId = windowInfo.appId || '';
  const appName = windowInfo.appName;
  const windowIdStr = String(windowInfo.id);
  const windowName = windowInfo.title || appName;
  const appIcon = appId ? await getAppIconBase64(appId).catch(() => null) : null;
  return {
    appId,
    appName,
    windowId: windowIdStr,
    windowName,
    appIcon,
  };
}

const EXCLUDED_BUNDLE_IDS = new Set([
  '',
  'com.apple.controlcenter',
  'com.apple.notificationcenterui',
  'com.apple.accessibility.universalAccessAuthWarn',
]);

export async function listRunningApplications(): Promise<RunningApplicationInfo[]> {
  const windows = await enumerateWindows();
  const grouped = new Map<string, RunningApplicationInfo>();

  for (const window of windows) {
    const appId = window.appId || `app:${window.ownerName || window.appName || 'unknown'}`;
    if (EXCLUDED_BUNDLE_IDS.has(appId)) {
      continue;
    }
    if (window.bounds && (window.bounds.width < 100 || window.bounds.height < 100)) {
      continue;
    }
    const existing = grouped.get(appId);
    const windowEntry: ApplicationWindowInfo = {
      id: String(window.id),
      title: window.title,
      bounds: window.bounds,
      isFrontmost: Boolean(window.isFrontmost),
      windowNumber: window.windowNumber,
    };
    if (existing) {
      existing.windows.push(windowEntry);
      existing.frontmost = existing.frontmost || Boolean(window.isFrontmost);
    } else {
      grouped.set(appId, {
        name: window.appName || window.ownerName || appId,
        appId,
        frontmost: Boolean(window.isFrontmost),
        windows: [windowEntry],
      });
    }
  }

  const applications = Array.from(grouped.values()).sort((a, b) => {
    if (a.frontmost !== b.frontmost) {
      return a.frontmost ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return await Promise.all(
    applications.map(async app => ({
      ...app,
      icon: await getAppIconBase64(app.appId).catch(() => null),
    }))
  );
}

/**
 * Preload window enumeration caches for faster first access.
 * Call this during server startup to warm the JXA script and caches.
 */
export async function preloadWindowEnumeration(): Promise<void> {
  try {
    await Promise.all([
      enumerateWindows({}).catch(() => []),
      enumerateWindows({ includeOffScreen: true }).catch(() => []),
    ]);
  } catch {
    // Ignore errors during preload - it's just warming the cache
  }
}

// --- App icon lookup helpers ---
const appIconCache = new Map<string, string | null>();
const appBundlePathCache = new Map<string, string | null>();
const APP_BUNDLE_SEARCH_ROOTS = [
  '/Applications',
  '/System/Applications',
  '/Applications/Utilities',
  '/System/Applications/Utilities',
] as const;
const KNOWN_BUNDLE_ID_PATHS: Record<string, readonly string[]> = {
  'com.apple.Photos': ['/System/Applications/Photos.app', '/Applications/Photos.app'],
};

const appIconRequests = new Map<string, Promise<string | null>>();
let appBundleScan: Promise<void> | null = null;

const exists = async (filePath: string): Promise<boolean> =>
  fsPromises.access(filePath).then(
    () => true,
    () => false
  );

const readBundleIdentifierFromAppPath = async (appPath: string): Promise<string | null> => {
  try {
    const { stdout } = await execFileAsync(
      'defaults',
      ['read', path.join(appPath, 'Contents', 'Info.plist'), 'CFBundleIdentifier'],
      { encoding: 'utf8', timeout: 1000 }
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
};

const listAppBundlesInDirectory = async (directoryPath: string): Promise<string[]> => {
  try {
    return (await fsPromises.readdir(directoryPath, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
      .map(entry => path.join(directoryPath, entry.name));
  } catch {
    return [];
  }
};

const resolveAppPathFromBundleId = async (appId: string): Promise<string | null> => {
  if (appBundlePathCache.has(appId)) return appBundlePathCache.get(appId) ?? null;

  for (const candidatePath of KNOWN_BUNDLE_ID_PATHS[appId] ?? []) {
    if ((await readBundleIdentifierFromAppPath(candidatePath)) === appId) {
      appBundlePathCache.set(appId, candidatePath);
      return candidatePath;
    }
  }

  try {
    const { stdout } = await execFileAsync('mdfind', [`kMDItemCFBundleIdentifier == "${appId}"`], {
      encoding: 'utf8',
      timeout: 2000,
    });
    const spotlightPath = stdout
      .split('\n')
      .map(line => line.trim())
      .find(line => line.length > 0 && line.endsWith('.app'));
    if (spotlightPath && (await exists(spotlightPath))) {
      appBundlePathCache.set(appId, spotlightPath);
      return spotlightPath;
    }
  } catch {
    // Spotlight is unavailable on some managed guests; inspect installed bundles asynchronously.
  }

  if (!appBundleScan) {
    appBundleScan = (async () => {
      for (const rootPath of APP_BUNDLE_SEARCH_ROOTS) {
        for (const appBundlePath of await listAppBundlesInDirectory(rootPath)) {
          const bundleIdentifier = await readBundleIdentifierFromAppPath(appBundlePath);
          if (bundleIdentifier && !appBundlePathCache.has(bundleIdentifier)) {
            appBundlePathCache.set(bundleIdentifier, appBundlePath);
          }
        }
      }
    })();
  }
  await appBundleScan;
  const resolved = appBundlePathCache.get(appId) ?? null;
  appBundlePathCache.set(appId, resolved);
  return resolved;
};

async function loadAppIconBase64(appId: string): Promise<string | null> {
  const appPath = await resolveAppPathFromBundleId(appId);
  if (!appPath) return null;
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
  let iconFileName = 'AppIcon';
  for (const property of ['CFBundleIconFile', 'CFBundleIconName']) {
    try {
      const { stdout } = await execFileAsync('defaults', ['read', infoPlistPath, property], {
        encoding: 'utf8',
        timeout: 1000,
      });
      if (stdout.trim()) {
        iconFileName = stdout.trim();
        break;
      }
    } catch {
      // Try the alternate bundle icon property.
    }
  }
  if (!iconFileName.endsWith('.icns')) iconFileName += '.icns';
  const tempDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-app-icon-'));
  try {
    const tmpPng = path.join(tempDirectory, 'icon.png');
    for (const name of new Set([iconFileName, 'AppIcon.icns', 'app.icns', 'Icon.icns'])) {
      const sourcePath = path.join(appPath, 'Contents', 'Resources', name);
      if (!(await exists(sourcePath))) continue;
      try {
        await execFileAsync(
          'sips',
          ['-s', 'format', 'png', sourcePath, '--out', tmpPng, '--resampleHeight', '64'],
          { timeout: 2000 }
        );
        return `data:image/png;base64,${(await fsPromises.readFile(tmpPng)).toString('base64')}`;
      } catch {
        // An unusable icon should not prevent listing windows or returning other applications.
      }
    }
    return null;
  } finally {
    await fsPromises.rm(tempDirectory, { recursive: true, force: true });
  }
}

export async function getAppIconBase64(appId: string): Promise<string | null> {
  if (!appId || process.platform !== 'darwin') return null;
  if (appIconCache.has(appId)) return appIconCache.get(appId) ?? null;
  const existing = appIconRequests.get(appId);
  if (existing) return existing;
  const request = loadAppIconBase64(appId)
    .catch(() => null)
    .then(icon => {
      if (appIconRequests.get(appId) === request) {
        appIconCache.set(appId, icon);
        appIconRequests.delete(appId);
      }
      return icon;
    });
  appIconRequests.set(appId, request);
  return request;
}

export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  await Promise.all(bundleIds.map(id => getAppIconBase64(id)));
}

export function getCachedAppIcon(appId: string): string | null | undefined {
  return appIconCache.get(appId);
}

export function clearAppIconCache(): void {
  appIconCache.clear();
  appIconRequests.clear();
  appBundlePathCache.clear();
  appBundleScan = null;
}

/**
 * MacWindowManagementService - macOS implementation of IWindowManagementService
 *
 * Uses JavaScript for Automation (JXA) to enumerate windows via CGWindowListCopyWindowInfo.
 * This is faster and more reliable than AppleScript for window enumeration.
 */
@singleton()
export class MacWindowManagementService implements IWindowManagementService {
  async enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]> {
    return enumerateWindows(filter);
  }

  async getWindowById(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<EnumeratedWindow | null> {
    return getWindowById(windowId, options);
  }

  async getWindowIdentity(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<WindowIdentity | null> {
    return getWindowIdentity(windowId, options);
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    return listRunningApplications();
  }

  async getAppIconBase64(appId: string): Promise<string | null> {
    return getAppIconBase64(appId);
  }

  async preloadAppIcons(bundleIds: string[]): Promise<void> {
    return preloadAppIcons(bundleIds);
  }

  getCachedAppIcon(appId: string): string | null | undefined {
    return getCachedAppIcon(appId);
  }

  clearAppIconCache(): void {
    clearAppIconCache();
  }
}
