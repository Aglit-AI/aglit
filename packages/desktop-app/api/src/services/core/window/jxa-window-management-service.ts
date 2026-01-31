/**
 * JXA Window Management Service
 *
 * macOS implementation of IWindowManagementService using JavaScript for Automation (JXA).
 * Uses CGWindowListCopyWindowInfo for efficient window enumeration.
 */

import { execFile, execSync } from 'child_process';
import * as fsSync from 'node:fs';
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

const WINDOW_CACHE_TTL_MS = 0; // Disable cache to avoid stale z-order in frontmost detection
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

function getBundleId(pid) {
    const key = String(pid);
    if (pidBundleCache[key]) { return pidBundleCache[key]; }
    let appId = '';
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.bundleIdentifier) {
        appId = ObjC.unwrap(app.bundleIdentifier);
    }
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

    // Skip non-standard layers and zero-sized windows (e.g. Dock/menu artifacts).
    if (windowLayer !== 0) {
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

const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

function normalizeWindowIdInput(value: string | number): { raw: string; numeric: number } | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const num = Math.trunc(value);
    return { raw: String(num), numeric: num };
  }
  if (typeof value === 'string') {
    const num = Number(value.trim());
    if (Number.isFinite(num)) {
      return { raw: String(Math.trunc(num)), numeric: Math.trunc(num) };
    }
  }
  // Not a numeric CGWindowNumber - could be a terminal ID, file path, etc.
  return null;
}

function windowMatchesId(
  window: EnumeratedWindow,
  target: { raw: string; numeric: number }
): boolean {
  if (!window) return false;
  // Window ID is just the CGWindowNumber as string
  return window.id === target.raw || window.windowNumber === target.numeric;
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
  const skipCache = Boolean(filter?.appId || filter?.appName);
  const cacheEnabled = WINDOW_CACHE_TTL_MS > 0 && !skipCache;
  if (cacheEnabled) {
    const now = Date.now();
    const cached = windowCache.get(filterKey);
    if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
      return cached.data;
    }

    const pending = pendingEnumerations.get(filterKey);
    if (pending) {
      return pending;
    }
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
      console.log(
        `⏱️ [WindowManagementService] osascript enumeration completed in ${execTime.toFixed(0)}ms`
      );

      const parsed = stdout.trim().length ? (JSON.parse(stdout) as EnumeratedWindow[]) : [];
      if (cacheEnabled) {
        windowCache.set(filterKey, { timestamp: Date.now(), data: parsed });
      }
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
      if (cacheEnabled) {
        const fallback = windowCache.get(filterKey);
        if (fallback) {
          console.warn('⚠️ [WindowManagementService] Using cached window metadata after failure');
          return fallback.data;
        }
      }
      throw error;
    } finally {
      if (cacheEnabled) {
        pendingEnumerations.delete(filterKey);
      }
    }
  })();

  if (cacheEnabled) {
    pendingEnumerations.set(filterKey, enumerationPromise);
  }
  return enumerationPromise;
}

async function enumerateWindowsWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterName = normalizeFilterValue(filter.appName);
  const filterBundle = normalizeFilterValue(filter.appId);
  const psScript = `
$ErrorActionPreference = 'Stop';
$user32Def = @'
using System;
using System.Runtime.InteropServices;
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
public static class User32 {
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
'@
Add-Type -TypeDefinition $user32Def -ErrorAction SilentlyContinue | Out-Null
$foreground = [User32]::GetForegroundWindow()
$genericTitles = @('App', 'Application Frame Host', 'ApplicationFrameHost', 'Window', 'Program')
function Resolve-AppName([string]$processName, [string]$windowTitle, [string]$exePath) {
  $title = if ($windowTitle) { $windowTitle.Trim() } else { '' }
  $titleIsGeneric = (-not $title) -or ($genericTitles -contains $title)
  $fileDescription = $null
  $productName = $null
  if ($exePath) {
    try {
      $versionInfo = (Get-Item -LiteralPath $exePath -ErrorAction Stop).VersionInfo
      $fileDescription = $versionInfo.FileDescription
      $productName = $versionInfo.ProductName
    } catch {
      $fileDescription = $null
      $productName = $null
    }
  }
  if ($processName -ieq 'ApplicationFrameHost' -and -not $titleIsGeneric) { return $title }
  if ($fileDescription -and $fileDescription.Trim().Length -gt 0) { return $fileDescription }
  if ($productName -and $productName.Trim().Length -gt 0) { return $productName }
  if ($processName -ieq 'ApplicationFrameHost' -and $title) { return $title }
  return $processName
}
$windows = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  $rect = New-Object RECT
  $hasRect = [User32]::GetWindowRect([IntPtr]$_.MainWindowHandle, [ref]$rect)
  $width = if ($hasRect) { $rect.Right - $rect.Left } else { 0 }
  $height = if ($hasRect) { $rect.Bottom - $rect.Top } else { 0 }
  $bounds = if ($hasRect -and $width -gt 0 -and $height -gt 0) {
    @{ x = $rect.Left; y = $rect.Top; width = $width; height = $height }
  } else { $null }
  $processName = $_.ProcessName
  $windowTitle = $_.MainWindowTitle
  $exePath = $_.Path
  if (-not $exePath) {
    try {
      $exePath = (Get-CimInstance Win32_Process -Filter "ProcessId = $($_.Id)" -ErrorAction Stop).ExecutablePath
    } catch {
      $exePath = $null
    }
  }
  $appName = Resolve-AppName $processName $windowTitle $exePath
  $isFrontmost = if ($foreground -and [Int64]$foreground -eq [Int64]$_.MainWindowHandle) { $true } else { $false }
  [PSCustomObject]@{
    id = [Int64]$_.MainWindowHandle
    title = $windowTitle
    appName = $appName
    appId = if ($exePath) { $exePath } else { $processName }
    pid = $_.Id
    bounds = $bounds
    isFrontmost = $isFrontmost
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
        appId: item.appId || item.appName,
        pid: item.pid,
        isOnScreen: true,
        isFrontmost: Boolean(item.isFrontmost),
        bounds: item.bounds ?? undefined,
      }))
      .filter(window => {
        if (filterBundle && !(window.appId || '').toLowerCase().includes(filterBundle)) {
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
        appId: appName,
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
    const filterBundle = normalizeFilterValue(filter.appId);
    return windows.filter(window => {
      const bundleLower = (window.appId || '').toLowerCase();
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
    console.warn(
      '⚠️ [WindowManagementService] Failed to enumerate Linux windows via wmctrl:',
      error
    );
    return [];
  }
}

export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  const target = normalizeWindowIdInput(windowId);
  if (!target) {
    // Not a valid CGWindowNumber - could be a terminal ID, file path, etc.
    return null;
  }

  const includeOffScreen = options?.includeOffScreen ?? false;
  const filterKey = JSON.stringify({ includeOffScreen });
  const cached = windowCache.get(filterKey);
  const now = Date.now();

  if (cached && now - cached.timestamp < WINDOW_CACHE_TTL_MS) {
    // Try to find the window in the cache
    const cachedWindow = cached.data.find(window => windowMatchesId(window, target));
    if (cachedWindow) {
      return cachedWindow;
    }
    // Window not found in cache - force a refresh to see if it appeared
    // (invalidate the cache so enumerateWindows will fetch fresh data)
    windowCache.delete(filterKey);
  }

  // Enumerate windows (cache was either stale or invalidated above)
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
  // appId = macOS bundle ID (e.g., "com.apple.finder", "com.google.Chrome")
  const appId = windowInfo.appId || '';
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
    // Warm up both on-screen only and include-off-screen caches in parallel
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

export async function getAppIconBase64(appId: string): Promise<string | null> {
  if (!appId || process.platform !== 'darwin') {
    return null;
  }
  if (appIconCache.has(appId)) {
    return appIconCache.get(appId) ?? null;
  }

  try {
    const appPath = execSync(`mdfind "kMDItemCFBundleIdentifier == '${appId}'" | head -1`, {
      encoding: 'utf-8',
      timeout: 2000,
    }).trim();

    if (!appPath) {
      appIconCache.set(appId, null);
      return null;
    }

    const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
    if (!fsSync.existsSync(infoPlistPath)) {
      appIconCache.set(appId, null);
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
    const tmpPng = path.join(os.tmpdir(), `icon-${appId.replace(/\./g, '-')}-${Date.now()}.png`);

    const convertIconToBase64 = (sourcePath: string): string | null => {
      try {
        execSync(
          `sips -s format png "${sourcePath}" --out "${tmpPng}" --resampleHeight 64 2>/dev/null`,
          {
            timeout: 2000,
          }
        );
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
        appIconCache.set(appId, converted);
        return converted;
      }
    }

    const fallbacks = ['AppIcon.icns', 'app.icns', 'Icon.icns'];
    for (const fallback of fallbacks) {
      const fallbackPath = path.join(appPath, 'Contents', 'Resources', fallback);
      if (fsSync.existsSync(fallbackPath)) {
        const converted = convertIconToBase64(fallbackPath);
        if (converted) {
          appIconCache.set(appId, converted);
          return converted;
        }
      }
    }

    appIconCache.set(appId, null);
    return null;
  } catch {
    appIconCache.set(appId, null);
    return null;
  }
}

export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  await Promise.all(bundleIds.map(id => getAppIconBase64(id)));
}

export function getCachedAppIcon(appId: string): string | null | undefined {
  return appIconCache.get(appId);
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
