/**
 * JXA Window Management Service
 *
 * macOS implementation of IWindowManagementService using JavaScript for Automation (JXA).
 * Uses CGWindowListCopyWindowInfo for efficient window enumeration.
 */

import * as fsPromises from 'node:fs/promises';
import * as fsSync from 'node:fs';
import { execFile, execSync } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as os from 'os';
import { singleton } from 'tsyringe';

import {
  IWindowManagementService,
  EnumeratedWindow,
  WindowFilter,
  WindowIdentity,
  ApplicationWindowInfo,
  RunningApplicationInfo,
} from './window-management-interface';

// Re-export types for backwards compatibility
export type {
  EnumeratedWindow,
  WindowFilter,
  WindowIdentity,
  ApplicationWindowInfo,
  RunningApplicationInfo,
} from './window-management-interface';

// Re-export tool category icons from @aglit-ai/types
// This centralizes all icon management (native app icons + tool category icons)
export {
  TOOL_ICON_BROWSER,
  TOOL_ICON_TERMINAL,
  TOOL_ICON_DESKTOP,
  TOOL_ICON_FILE,
  TOOL_ICON_APP,
  TOOL_ICON_SYSTEM,
  TOOL_ICON_IMAGE,
  TOOL_ICON_DEBUGGER,
  TOOL_ICON_ASSET,
  TOOL_ICON_CODE_DEBUGGER,
  TOOL_CATEGORY_ICONS,
  deriveToolIcon,
  resolveToolIcon,
} from '@aglit-ai/types';

const execFileAsync = promisify(execFile);

const WINDOW_CACHE_TTL_MS = 30000; // 30 second cache for window enumeration
const windowCache = new Map<string, { timestamp: number; data: EnumeratedWindow[] }>();
const pendingEnumerations = new Map<string, Promise<EnumeratedWindow[]>>();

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

let filterBundle = normalized(filter.bundleId);
let filterApp = normalized(filter.appName);
if (!filterApp && filterBundle) {
    const parts = filterBundle.split('.');
    filterApp = parts[parts.length - 1];
}

function matchesFilter(bundleId, ownerName, title) {
    if (!filterBundle && !filterApp) { return true; }
    const bundleLower = bundleId ? bundleId.toLowerCase() : '';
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

const options = $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements;
const windowInfoRef = $.CGWindowListCopyWindowInfo(options, $.kCGNullWindowID);
const windowArray = windowInfoRef ? ObjC.castRefToObject(windowInfoRef) : null;
const windowCount = windowArray ? windowArray.count : 0;
const results = [];

const workspace = $.NSWorkspace.sharedWorkspace;
const frontApp = workspace.frontmostApplication;
const frontPid = frontApp ? frontApp.processIdentifier : 0;
const pidBundleCache = {};

function getBundleId(pid) {
    const key = String(pid);
    if (pidBundleCache[key]) { return pidBundleCache[key]; }
    let bundleId = '';
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.bundleIdentifier) {
        bundleId = ObjC.unwrap(app.bundleIdentifier);
    }
    pidBundleCache[key] = bundleId || '';
    return pidBundleCache[key];
}

for (let i = 0; i < windowCount; i++) {
    const dict = windowArray.objectAtIndex(i);
    const ownerName = unwrapValue(dict.objectForKey('kCGWindowOwnerName')) || '';
    const windowName = unwrapValue(dict.objectForKey('kCGWindowName')) || '';
    const pid = unwrapValue(dict.objectForKey('kCGWindowOwnerPID')) || 0;
    const bundleId = getBundleId(pid);

    if (!matchesFilter(bundleId, ownerName, windowName)) {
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

    results.push({
        id: 'window:' + windowNumber + ':0',
        windowNumber: windowNumber,
        title: windowName,
        appName: ownerName,
        ownerName: ownerName,
        bundleId: bundleId,
        pid: pid,
        isOnScreen: isOnScreen,
        isFrontmost: pid === frontPid,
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

const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

function normalizeWindowIdInput(value: string | number): { raw: string; numeric?: number } {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { raw: String(Math.trunc(value)), numeric: Math.trunc(value) };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = trimmed.match(/window:(\d+)/i);
    if (match) {
      return { raw: trimmed, numeric: Number(match[1]) };
    }
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber)) {
      return { raw: trimmed, numeric: Math.trunc(asNumber) };
    }
    return { raw: trimmed };
  }
  return { raw: '' };
}

function windowMatchesId(window: EnumeratedWindow, target: { raw: string; numeric?: number }): boolean {
  if (!window || !target.raw) {
    return false;
  }
  if (String(window.id) === target.raw) {
    return true;
  }
  if (typeof target.numeric === 'number') {
    if (window.windowNumber && window.windowNumber === target.numeric) {
      return true;
    }
    if (!window.id.startsWith('window:')) {
      const numericId = Number(window.id);
      if (Number.isFinite(numericId) && numericId === target.numeric) {
        return true;
      }
    }
  }
  return false;
}

export async function enumerateWindows(filter: WindowFilter = {}): Promise<EnumeratedWindow[]> {
  switch (process.platform) {
    case 'darwin':
      return enumerateMacWindows(filter);
    case 'win32':
      return enumerateWindowsWindows(filter);
    case 'linux':
      return enumerateWindowsLinux(filter);
    default:
      return [];
  }
}

async function enumerateMacWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterKey = JSON.stringify(filter ?? {});
  const now = Date.now();
  const cached = windowCache.get(filterKey);
  if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
    return cached.data;
  }

  const pending = pendingEnumerations.get(filterKey);
  if (pending) {
    return pending;
  }

  const startTime = Date.now();
  console.log(`🔍 [WindowManagementService] Starting window enumeration for filter:`, filter);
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

      const parsed = stdout.trim().length ? (JSON.parse(stdout) as EnumeratedWindow[]) : [];
      console.log(
        `✅ [WindowManagementService] JXA enumeration returned ${parsed.length} windows (exec: ${execTime.toFixed(2)}ms, total: ${Date.now() - startTime}ms)`
      );
      windowCache.set(filterKey, { timestamp: Date.now(), data: parsed });
      return parsed;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        console.error(
          '❌ [WindowManagementService] Failed to invoke osascript. Ensure macOS Automation permissions are available.'
        );
      }
      const stderrText = error?.stderr?.toString?.()?.trim();
      if (stderrText) {
        console.error('❌ [WindowManagementService] osascript stderr:', stderrText);
      }
      console.error('❌ [WindowManagementService] JXA enumeration failed:', error);
      const fallback = windowCache.get(filterKey);
      if (fallback) {
        console.warn('⚠️ [WindowManagementService] Using cached window metadata after failure');
        return fallback.data;
      }
      throw error;
    } finally {
      pendingEnumerations.delete(filterKey);
    }
  })();

  pendingEnumerations.set(filterKey, enumerationPromise);
  return enumerationPromise;
}

async function enumerateWindowsWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterName = normalizeFilterValue(filter.appName);
  const filterBundle = normalizeFilterValue(filter.bundleId);
  const psScript = `
$ErrorActionPreference = 'Stop';
$windows = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  [PSCustomObject]@{
    id = [Int64]$_.MainWindowHandle
    title = $_.MainWindowTitle
    appName = $_.ProcessName
    bundleId = if ($_.Path) { $_.Path } else { $_.ProcessName }
    pid = $_.Id
  }
};
$windows | ConvertTo-Json -Compress
`;
  try {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], {
      timeout: 8000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const parsed = stdout.trim().length ? (JSON.parse(stdout) as any[]) : [];
    const mapped: EnumeratedWindow[] = parsed
      .map(item => ({
        id: String(item.id),
        title: item.title,
        appName: item.appName,
        ownerName: item.appName,
        bundleId: item.bundleId || item.appName,
        pid: item.pid,
        isOnScreen: true,
      }))
      .filter(window => {
        if (filterBundle && !(window.bundleId || '').toLowerCase().includes(filterBundle)) {
          return false;
        }
        if (filterName && !(window.appName || '').toLowerCase().includes(filterName)) {
          return false;
        }
        return true;
      });
    return mapped;
  } catch (error) {
    console.warn(
      '⚠️ [WindowManagementService] Failed to enumerate Windows windows via PowerShell:',
      error
    );
    return [];
  }
}

async function enumerateWindowsLinux(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lpG'], { timeout: 5000 });
    const lines = stdout.split('\n').filter(line => line.trim().length > 0);
    const windows: EnumeratedWindow[] = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 9) continue;
      const windowId = parts[0];
      const pid = Number(parts[2]);
      const x = Number(parts[3]);
      const y = Number(parts[4]);
      const width = Number(parts[5]);
      const height = Number(parts[6]);
      const title = parts.slice(8).join(' ');
      const appName = path.basename(parts[7]);
      windows.push({
        id: windowId,
        title,
        appName,
        ownerName: appName,
        bundleId: appName,
        pid: Number.isFinite(pid) ? pid : undefined,
        isOnScreen: true,
        bounds: {
          x: Number.isFinite(x) ? x : 0,
          y: Number.isFinite(y) ? y : 0,
          width: Number.isFinite(width) ? width : 0,
          height: Number.isFinite(height) ? height : 0,
        },
      });
    }

    const filterName = normalizeFilterValue(filter.appName);
    const filterBundle = normalizeFilterValue(filter.bundleId);
    return windows.filter(window => {
      const bundleLower = (window.bundleId || '').toLowerCase();
      const appLower = (window.appName || '').toLowerCase();
      if (filterBundle && !bundleLower.includes(filterBundle)) {
        return false;
      }
      if (filterName && !appLower.includes(filterName)) {
        return false;
      }
      return true;
    });
  } catch (error) {
    console.warn('⚠️ [WindowManagementService] Failed to enumerate Linux windows via wmctrl:', error);
    return [];
  }
}

export async function getWindowById(windowId: string | number): Promise<EnumeratedWindow | null> {
  const target = normalizeWindowIdInput(windowId);

  // First check if we have a valid cached result
  const filterKey = JSON.stringify({});
  const cached = windowCache.get(filterKey);
  const now = Date.now();

  if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
    // Try to find the window in the cache
    const cachedWindow = cached.data.find(window => windowMatchesId(window, target));
    if (cachedWindow) {
      return cachedWindow;
    }
    // Window not found in cache - refresh to see if it appeared
  }

  // Enumerate windows (uses cache internally if still valid)
  const windows = await enumerateWindows();
  return windows.find(window => windowMatchesId(window, target)) || null;
}

export async function getWindowIdentity(windowId: string | number): Promise<WindowIdentity | null> {
  const windowInfo = await getWindowById(windowId);
  if (!windowInfo) {
    return null;
  }
  // appId = macOS bundle ID (e.g., "com.apple.finder", "com.google.Chrome")
  const appId = windowInfo.bundleId || '';
  // appName comes from kCGWindowOwnerName
  const appName = windowInfo.appName;
  // windowId = CGWindowNumber-based identifier (e.g., "window:1234:0")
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
    const bundleId = window.bundleId || `app:${window.ownerName || window.appName || 'unknown'}`;
    if (EXCLUDED_BUNDLE_IDS.has(bundleId)) {
      continue;
    }
    if (
      window.bounds &&
      (window.bounds.width < 100 || window.bounds.height < 100)
    ) {
      continue;
    }
    const existing = grouped.get(bundleId);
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
      grouped.set(bundleId, {
        name: window.appName || window.ownerName || bundleId,
        bundleId,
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
      icon: await getAppIconBase64(app.bundleId).catch(() => null),
    }))
  );
}

// --- App icon lookup helpers ---
const appIconCache = new Map<string, string | null>();

export async function getAppIconBase64(bundleId: string): Promise<string | null> {
  if (!bundleId || process.platform !== 'darwin') {
    return null;
  }
  if (appIconCache.has(bundleId)) {
    return appIconCache.get(bundleId) ?? null;
  }

  try {
    const appPath = execSync(
      `mdfind "kMDItemCFBundleIdentifier == '${bundleId}'" | head -1`,
      { encoding: 'utf-8', timeout: 2000 }
    ).trim();

    if (!appPath) {
      appIconCache.set(bundleId, null);
      return null;
    }

    const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
    if (!fsSync.existsSync(infoPlistPath)) {
      appIconCache.set(bundleId, null);
      return null;
    }

    let iconFileName: string;
    try {
      iconFileName = execSync(
        `defaults read "${infoPlistPath}" CFBundleIconFile 2>/dev/null || defaults read "${infoPlistPath}" CFBundleIconName 2>/dev/null`,
        { encoding: 'utf-8', timeout: 1000 }
      ).trim();
    } catch {
      iconFileName = 'AppIcon';
    }

    if (!iconFileName.endsWith('.icns')) {
      iconFileName += '.icns';
    }

    const iconPath = path.join(appPath, 'Contents', 'Resources', iconFileName);
    const tmpPng = `/tmp/icon-${bundleId.replace(/\./g, '-')}-${Date.now()}.png`;

    const convertIconToBase64 = (sourcePath: string): string | null => {
      try {
        execSync(`sips -s format png "${sourcePath}" --out "${tmpPng}" --resampleHeight 64 2>/dev/null`, {
          timeout: 2000,
        });
        const pngData = fsSync.readFileSync(tmpPng);
        fsSync.unlinkSync(tmpPng);
        return `data:image/png;base64,${pngData.toString('base64')}`;
      } catch {
        return null;
      }
    };

    if (fsSync.existsSync(iconPath)) {
      const converted = convertIconToBase64(iconPath);
      if (converted) {
        appIconCache.set(bundleId, converted);
        return converted;
      }
    }

    const fallbacks = ['AppIcon.icns', 'app.icns', 'Icon.icns'];
    for (const fallback of fallbacks) {
      const fallbackPath = path.join(appPath, 'Contents', 'Resources', fallback);
      if (fsSync.existsSync(fallbackPath)) {
        const converted = convertIconToBase64(fallbackPath);
        if (converted) {
          appIconCache.set(bundleId, converted);
          return converted;
        }
      }
    }

    appIconCache.set(bundleId, null);
    return null;
  } catch {
    appIconCache.set(bundleId, null);
    return null;
  }
}

export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  await Promise.all(bundleIds.map(id => getAppIconBase64(id)));
}

export function getCachedAppIcon(bundleId: string): string | null | undefined {
  return appIconCache.get(bundleId);
}

export function clearAppIconCache(): void {
  appIconCache.clear();
}

/**
 * JxaWindowManagementService - macOS implementation of IWindowManagementService
 *
 * Uses JavaScript for Automation (JXA) to enumerate windows via CGWindowListCopyWindowInfo.
 * This is faster and more reliable than AppleScript for window enumeration.
 */
@singleton()
export class JxaWindowManagementService implements IWindowManagementService {
  async enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]> {
    return enumerateWindows(filter);
  }

  async getWindowById(windowId: string | number): Promise<EnumeratedWindow | null> {
    return getWindowById(windowId);
  }

  async getWindowIdentity(windowId: string | number): Promise<WindowIdentity | null> {
    return getWindowIdentity(windowId);
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    return listRunningApplications();
  }

  async getAppIconBase64(bundleId: string): Promise<string | null> {
    return getAppIconBase64(bundleId);
  }

  async preloadAppIcons(bundleIds: string[]): Promise<void> {
    return preloadAppIcons(bundleIds);
  }

  getCachedAppIcon(bundleId: string): string | null | undefined {
    return getCachedAppIcon(bundleId);
  }

  clearAppIconCache(): void {
    clearAppIconCache();
  }
}
