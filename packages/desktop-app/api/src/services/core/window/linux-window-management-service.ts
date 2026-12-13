/**
 * Linux Window Management Service
 *
 * Linux implementation of IWindowManagementService using wmctrl.
 */

import { execFile } from 'child_process';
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
import { windowMatchesAppFilter } from './window-utils';

const execFileAsync = promisify(execFile);

async function enumerateLinuxWindows(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lpGx'], { timeout: 5000 });
    const activeId = await execFileAsync('xdotool', ['getactivewindow'], { timeout: 1500 })
      .then(result => Number.parseInt(result.stdout, 10))
      .catch(() => undefined);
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
      // wmctrl -lpGx puts WM_CLASS before the hostname and title.
      const title = parts.slice(9).join(' ');
      const appName = parts[7].split('.').pop() || parts[7];
      windows.push({
        id: windowId,
        title,
        appName,
        ownerName: appName,
        appId: parts[7],
        pid: Number.isFinite(pid) ? pid : undefined,
        isOnScreen: true,
        isFrontmost: Number.parseInt(windowId, 16) === activeId,
        bounds: {
          x: Number.isFinite(x) ? x : 0,
          y: Number.isFinite(y) ? y : 0,
          width: Number.isFinite(width) ? width : 0,
          height: Number.isFinite(height) ? height : 0,
        },
      });
    }

    return windows.filter(window =>
      windowMatchesAppFilter(window, { appId: filter.appId, appName: filter.appName })
    );
  } catch (error) {
    console.warn('[WindowManagementService] Failed to enumerate Linux windows via wmctrl:', error);
    return [];
  }
}

export async function enumerateWindows(filter: WindowFilter = {}): Promise<EnumeratedWindow[]> {
  if (process.platform !== 'linux') {
    return [];
  }
  return enumerateLinuxWindows(filter);
}

export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  const normalized =
    typeof windowId === 'string' && windowId.trim().length > 0
      ? windowId.trim()
      : typeof windowId === 'number' && Number.isFinite(windowId)
        ? String(Math.trunc(windowId))
        : '';
  if (!normalized) {
    return null;
  }

  const windows = await enumerateWindows({ includeOffScreen: options?.includeOffScreen });
  return windows.find(window => window.id === normalized) || null;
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

export async function getAppIconBase64(_appId: string): Promise<string | null> {
  return null;
}

export async function preloadAppIcons(_bundleIds: string[]): Promise<void> {
  return;
}

export function getCachedAppIcon(_appId: string): string | null | undefined {
  return null;
}

export function clearAppIconCache(): void {
  return;
}

@singleton()
export class LinuxWindowManagementService implements IWindowManagementService {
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
