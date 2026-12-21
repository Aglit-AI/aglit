import {readNativeWindowsAppIcon,cachedNativeWindowsAppIcon,clearNativeWindowsAppIcons} from './windows-native-app';
import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { singleton } from 'tsyringe';
import { promisify } from 'util';

import type {
  ApplicationWindowInfo,
  EnumeratedWindow,
  IWindowManagementService,
  RunningApplicationInfo,
  WindowFilter,
  WindowIdentity,
} from './window-management-interface';
import {
  extractJsonValue,
  normalizeWindowIdInput,
  parseJsonObjectArray,
  windowMatchesAppFilter,
  windowMatchesId,
} from './window-utils';
import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';

const execFileAsync = promisify(execFile);

const helperPathCache: { path: string | null } = { path: null };

function resolveHelperPath(): string | null {
  if (helperPathCache.path && fs.existsSync(helperPathCache.path)) {
    return helperPathCache.path;
  }

  const workspaceRoot = PathManager.findWorkspaceRoot();
  const workspaceCandidate = workspaceRoot
    ? path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'windows-window-enumeration-helper',
        'bin',
        'Release',
        'net8.0',
        'WindowsWindowEnumerationHelper.exe'
      )
    : null;
  const workspacePublishCandidate = workspaceRoot
    ? path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'windows-window-enumeration-helper',
        'bin',
        'Release',
        'net8.0',
        'win-x64',
        'publish',
        'WindowsWindowEnumerationHelper.exe'
      )
    : null;

  const candidates = [
    ...(workspacePublishCandidate ? [workspacePublishCandidate] : []),
    path.resolve(
      __dirname,
      '../../../../native/windows-window-enumeration-helper/bin/Debug/net8.0/WindowsWindowEnumerationHelper.exe'
    ),
    path.resolve(
      __dirname,
      '../../../../native/windows-window-enumeration-helper/bin/Release/net8.0/WindowsWindowEnumerationHelper.exe'
    ),
    ...(workspaceCandidate ? [workspaceCandidate] : []),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-window-enumeration-helper/bin/Release/net8.0/win-x64/publish/WindowsWindowEnumerationHelper.exe'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-window-enumeration-helper/bin/Debug/net8.0/WindowsWindowEnumerationHelper.exe'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-window-enumeration-helper/bin/Release/net8.0/WindowsWindowEnumerationHelper.exe'
    ),
    path.join(PathManager.getAppInstallationPath(), 'native/WindowsWindowEnumerationHelper.exe'),
  ];
  try {
    // An installed runtime ships the helper here. Without this entry every lookup
    // fell back to a PowerShell script that compiles C# on each call.
    candidates.push(
      PathManager.getRuntimePath(
        'dist-electron',
        'desktop-app',
        'native',
        'WindowsWindowEnumerationHelper.exe'
      )
    );
  } catch {
    // No installed runtime root (a source checkout): the entries above cover it.
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      helperPathCache.path = candidate;
      return candidate;
    }
  }

  return null;
}

async function enumerateWindowsWithHelper(
  filter: WindowFilter
): Promise<EnumeratedWindow[] | null> {
  const helperPath = resolveHelperPath();
  if (!helperPath) {
    return null;
  }

  const filterPayload = JSON.stringify(filter ?? {});

  return new Promise((resolve, reject) => {
    const child = spawn(helperPath, [], withWindowsHideSpawn({ stdio: ['pipe', 'pipe', 'pipe'] }));
    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code !== 0 && stderr.trim().length > 0) {
        return reject(new Error(stderr.trim()));
      }
      try {
        const parsed = parseJsonObjectArray<any>(stdout);
        const mapped: EnumeratedWindow[] = parsed.map(item => ({
          id: String(item.id ?? item.Id),
          title: item.title,
          appName: item.appName,
          ownerName: item.appName,
          appId: item.appId || item.appName,
          pid: item.pid,
          isOnScreen: Boolean(item.isOnScreen ?? true),
          isFrontmost: Boolean(item.isFrontmost),
          bounds: item.bounds ?? undefined,
        }));
        resolve(mapped);
      } catch (error) {
        reject(error);
      }
    });

    try {
      child.stdin?.write(filterPayload);
      child.stdin?.end();
    } catch (error) {
      reject(error as Error);
    }
  });
}

async function enumerateWindowsWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  try {
    const helperResult = await enumerateWindowsWithHelper(filter);
    // An empty helper payload is not authoritative. The native helper can miss
    // console/Edge hwnds that Get-Process still returns (size filters, session
    // isolation, or an older baseline binary), and `[]` is truthy in JS.
    if (helperResult && helperResult.length > 0) {
      const matched = helperResult.filter(window =>
        windowMatchesAppFilter(window, { appId: filter.appId, appName: filter.appName })
      );
      if (matched.length > 0 || (!filter.appId && !filter.appName)) {
        return matched;
      }
    }
  } catch (error) {
    console.warn(
      '[WindowManagementService] Windows helper enumeration failed, falling back to PowerShell:',
      error
    );
  }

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
    const parsed = parseJsonObjectArray<any>(stdout);
    const mapped: EnumeratedWindow[] = parsed
      .map(item => ({
        id: String(item.id ?? item.Id),
        title: item.title,
        appName: item.appName,
        ownerName: item.appName,
        appId: item.appId || item.appName,
        pid: item.pid,
        isOnScreen: true,
        isFrontmost: Boolean(item.isFrontmost),
        bounds: item.bounds ?? undefined,
      }))
      .filter(window =>
        windowMatchesAppFilter(window, { appId: filter.appId, appName: filter.appName })
      );
    return mapped;
  } catch (error) {
    console.warn(
      '⚠️ [WindowManagementService] Failed to enumerate Windows windows via PowerShell:',
      error
    );
    return [];
  }
}

export async function enumerateWindows(filter: WindowFilter = {}): Promise<EnumeratedWindow[]> {
  return enumerateWindowsWindows(filter);
}

async function queryWindowByHwnd(hwnd: number): Promise<EnumeratedWindow | null> {
  if (!Number.isFinite(hwnd) || hwnd <= 0) {
    return null;
  }

  const psScript = `
$ErrorActionPreference = 'Stop';
$ProgressPreference = 'SilentlyContinue';
$user32Def = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
public static class User32Hwnd {
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
'@
Add-Type -TypeDefinition $user32Def -ErrorAction SilentlyContinue | Out-Null
$handle = [IntPtr][Int64]${hwnd}
if (-not [User32Hwnd]::IsWindow($handle)) { Write-Output 'null'; exit 0 }
$titleBuffer = New-Object System.Text.StringBuilder 512
[void][User32Hwnd]::GetWindowText($handle, $titleBuffer, $titleBuffer.Capacity)
$rect = New-Object RECT
$hasRect = [User32Hwnd]::GetWindowRect($handle, [ref]$rect)
$width = if ($hasRect) { $rect.Right - $rect.Left } else { 0 }
$height = if ($hasRect) { $rect.Bottom - $rect.Top } else { 0 }
$processId = [uint32]0
[void][User32Hwnd]::GetWindowThreadProcessId($handle, [ref]$processId)
$process = if ($processId) { Get-Process -Id $processId -ErrorAction SilentlyContinue } else { $null }
$exePath = $null
if ($process) {
  $exePath = $process.Path
  if (-not $exePath) {
    try {
      $exePath = (Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop).ExecutablePath
    } catch {
      $exePath = $null
    }
  }
}
$foreground = [User32Hwnd]::GetForegroundWindow()
[PSCustomObject]@{
  id = [Int64]$handle
  title = $titleBuffer.ToString()
  appName = if ($process) { $process.ProcessName } else { $null }
  appId = if ($exePath) { $exePath } elseif ($process) { $process.ProcessName } else { $null }
  pid = [int]$processId
  bounds = if ($hasRect) { @{ x = $rect.Left; y = $rect.Top; width = $width; height = $height } } else { $null }
  isFrontmost = if ($foreground -and [Int64]$foreground -eq [Int64]$handle) { $true } else { $false }
  isOnScreen = [User32Hwnd]::IsWindowVisible($handle)
} | ConvertTo-Json -Compress
`;

  try {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    const parsed = extractJsonValue(stdout);
    if (!parsed || parsed === 'null' || typeof parsed !== 'object') {
      return null;
    }
    const item = parsed as {
      id?: number | string;
      title?: string;
      appName?: string;
      appId?: string;
      pid?: number;
      bounds?: EnumeratedWindow['bounds'];
      isFrontmost?: boolean;
      isOnScreen?: boolean;
    };
    if (item?.id === undefined || item?.id === null) {
      return null;
    }
    return {
      id: String(item.id),
      title: item.title || '',
      appName: item.appName || '',
      ownerName: item.appName || '',
      appId: item.appId || item.appName || '',
      pid: item.pid,
      isOnScreen: Boolean(item.isOnScreen ?? true),
      isFrontmost: Boolean(item.isFrontmost),
      bounds: item.bounds ?? undefined,
    };
  } catch (error) {
    console.warn('⚠️ [WindowManagementService] Failed to query Windows hwnd directly:', error);
    return null;
  }
}

export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  const target = normalizeWindowIdInput(windowId);
  if (!target) {
    return null;
  }

  const includeOffScreen = options?.includeOffScreen ?? true;
  const windows = await enumerateWindows({ includeOffScreen });
  const matched = windows.find(window => windowMatchesId(window, target));
  if (matched) {
    return matched;
  }
  // `includeOffScreen: true` can take a different helper path than `list`.
  // Re-run the unfiltered enumerator that list uses before hwnd inspect.
  if (includeOffScreen) {
    const listed = await enumerateWindows();
    const listedMatch = listed.find(window => windowMatchesId(window, target));
    if (listedMatch) {
      return listedMatch;
    }
  }
  return queryWindowByHwnd(target.numeric);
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
  return {
    appId,
    appName,
    windowId: windowIdStr,
    windowName,
    appIcon: null,
  };
}

export async function listRunningApplications(): Promise<RunningApplicationInfo[]> {
  const windows = await enumerateWindows();
  const grouped = new Map<string, RunningApplicationInfo>();

  for (const window of windows) {
    const appId = window.appId || `app:${window.ownerName || window.appName || 'unknown'}`;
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

  return applications.map(app => ({ ...app, icon: null }));
}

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

export async function getAppIconBase64(appId: string): Promise<string | null> {
  return readNativeWindowsAppIcon(appId);
}

export async function preloadAppIcons(_bundleIds: string[]): Promise<void> {
  return;
}

export function getCachedAppIcon(appId: string): string | null | undefined {
  return cachedNativeWindowsAppIcon(appId);
}

export function clearAppIconCache(): void {
  clearNativeWindowsAppIcons();
}

@singleton()
export class Win32WindowManagementService implements IWindowManagementService {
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
