import { promises as fs } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';

const execFileAsync = promisify(execFile);

export interface EnumeratedWindow {
  id: string;
  title: string;
  appName: string;
  bundleId: string;
  ownerName: string;
  pid?: number;
  isOnScreen: boolean;
  isFrontmost?: boolean;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface WindowFilter {
  bundleId?: string;
  appName?: string;
}

const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

// Cache to avoid re-enumerating windows within a short time window
// Increased from 2s to 30s to prevent expensive AppleScript re-execution during retries
const CACHE_TTL_MS = 30000; // 30 seconds
interface CacheEntry {
  timestamp: number;
  windows: EnumeratedWindow[];
}
const windowCache = new Map<string, CacheEntry>();

function getCacheKey(filter: WindowFilter): string {
  return JSON.stringify({ bundleId: filter.bundleId, appName: filter.appName });
}

function getCachedWindows(filter: WindowFilter): EnumeratedWindow[] | null {
  const key = getCacheKey(filter);
  const entry = windowCache.get(key);
  if (!entry) {
    return null;
  }
  const age = Date.now() - entry.timestamp;
  if (age > CACHE_TTL_MS) {
    windowCache.delete(key);
    return null;
  }
  return entry.windows;
}

function setCachedWindows(filter: WindowFilter, windows: EnumeratedWindow[]): void {
  const key = getCacheKey(filter);
  windowCache.set(key, {
    timestamp: Date.now(),
    windows,
  });
  // Clean up old entries
  if (windowCache.size > 20) {
    const now = Date.now();
    for (const [k, entry] of windowCache.entries()) {
      if (now - entry.timestamp > CACHE_TTL_MS) {
        windowCache.delete(k);
      }
    }
  }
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
  const startTime = Date.now();
  console.log(`🔍 [WindowEnumerator] Starting window enumeration for filter:`, filter);

  // Check cache first
  const cached = getCachedWindows(filter);
  if (cached) {
    console.log(`✅ [WindowEnumerator] Using cached windows (${cached.length} windows, took ${Date.now() - startTime}ms)`);
    return cached;
  }

  console.log(`🔍 [WindowEnumerator] No cache hit, using AppleScript for enumeration...`);
  const asStart = Date.now();
  const windows = await enumerateMacWindowsAppleScript(filter);
  console.log(`🔍 [WindowEnumerator] AppleScript enumeration returned ${windows.length} windows (took ${Date.now() - asStart}ms)`);

  // Cache the result (even if empty) to avoid repeated expensive calls
  setCachedWindows(filter, windows);
  console.log(`✅ [WindowEnumerator] Total enumeration time: ${Date.now() - startTime}ms`);

  return windows;
}

async function enumerateMacWindowsAppleScript(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterBundle = normalizeFilterValue(filter.bundleId);
  const filterName = normalizeFilterValue(filter.appName);
  const script = `
set targetBundle to "${filter.bundleId ? filter.bundleId.replace(/"/g, '\\"') : ''}"
set output to ""
set lineSep to "\\n"
tell application "System Events"
  set frontProcName to ""
  try
    set frontProcName to name of first process whose frontmost is true
  end try
  set procList to {}
  try
    set procList to every process whose background only is false
  on error errMsg number errNum
    -- Some processes disappear during enumeration (e.g., -1719). Fallback to manual filter.
    set procList to {}
    repeat with fallbackProc in every process
      try
        if background only of fallbackProc is false then
          set procList to procList & {fallbackProc}
        end if
      end try
    end repeat
  end try
  repeat with proc in procList
    set procName to ""
    try
      set procName to name of proc as text
    end try
    if procName is not "" then
      set procBundleId to ""
      try
        set procBundleId to bundle identifier of proc
      end try
      if targetBundle is not "" and procBundleId is "" then
        -- Skip windows when we cannot resolve a bundle identifier; prevents capturing unrelated apps
      else if targetBundle = "" or (procBundleId is not "" and procBundleId contains targetBundle) then
        set isFrontProc to (procName = frontProcName)
        set winIndex to 0
        repeat with winRef in windows of proc
          set winIndex to winIndex + 1
          set winTitle to ""
          try
            set winTitle to name of winRef as text
          end try
          set winId to ""
          try
            set winId to id of winRef as text
          end try
          set pos to {0, 0}
          set sizeVals to {0, 0}
          try
            set pos to position of winRef
            set sizeVals to size of winRef
          end try
          set xPos to item 1 of pos
          set yPos to item 2 of pos
          set wWidth to item 1 of sizeVals
          set wHeight to item 2 of sizeVals
          set output to output & procName & "|||" & procBundleId & "|||" & winId & "|||" & winTitle & "|||" & isFrontProc & "|||" & winIndex & "|||" & xPos & "|||" & yPos & "|||" & wWidth & "|||" & wHeight & lineSep
        end repeat
      end if
    end if
  end repeat
end tell
return output
`;

  try {
    const asStart = Date.now();
    console.log(`🔍 [WindowEnumerator] Executing AppleScript enumeration...`);
    const { stdout } = await execFileAsync('osascript', ['-e', script], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 8000, // Reduced timeout to keep tools responsive
    });
    console.log(`✅ [WindowEnumerator] AppleScript execution completed (took ${Date.now() - asStart}ms)`);
    const lines = stdout
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    console.log(`🔍 [WindowEnumerator] AppleScript returned ${lines.length} lines to parse`);

    return lines
      .map(line => {
        const [
          procName = '',
          rawBundleId = '',
          windowIdRaw = '',
          title = '',
          frontFlag = 'false',
          ,
          xRaw = '0',
          yRaw = '0',
          widthRaw = '0',
          heightRaw = '0',
        ] = line.split('|||');

        if (!procName) {
          return null;
        }

        if (filterName) {
          const normalized = filterName;
          if (!procName.toLowerCase().includes(normalized) && !title.toLowerCase().includes(normalized)) {
            return null;
          }
        }

        const procBundleId = rawBundleId || '';
        if (filterBundle) {
          const bundleLower = procBundleId.toLowerCase();
          if (!bundleLower.includes(filterBundle)) {
            return null;
          }
        }

        if (filterName) {
          const normalized = filterName;
          const nameLower = procName.toLowerCase();
          const titleLower = title.toLowerCase();
          if (!nameLower.includes(normalized) && !titleLower.includes(normalized)) {
            return null;
          }
        }

        if (filterBundle && procBundleId === '') {
          return null;
        }

        const parsedId = Number.parseInt(windowIdRaw, 10);
        const numericId = Number.isFinite(parsedId) && !Number.isNaN(parsedId) ? parsedId : undefined;

        return {
          id: `window:${numericId ?? Math.abs((procBundleId + procName + title).split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0))}:0`,
          title: title || '',
          appName: procName,
          ownerName: procName,
          bundleId: procBundleId || '',
          isOnScreen: true,
          isFrontmost: frontFlag === 'true',
          bounds: {
            x: Number.parseFloat(xRaw) || 0,
            y: Number.parseFloat(yRaw) || 0,
            width: Number.parseFloat(widthRaw) || 0,
            height: Number.parseFloat(heightRaw) || 0,
          },
        } as EnumeratedWindow;
      })
      .filter((item): item is EnumeratedWindow => Boolean(item));
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Failed to enumerate macOS windows via AppleScript:', error);
    return [];
  }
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
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], {
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });
    const parsed = stdout ? JSON.parse(stdout) : [];
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter(item => {
        if (!item) return false;
        const bundle = (item.bundleId || '').toLowerCase();
        const name = (item.appName || '').toLowerCase();
        if (filterBundle && bundle.indexOf(filterBundle) === -1 && name.indexOf(filterBundle) === -1) {
          return false;
        }
        if (filterName) {
          const title = (item.title || '').toLowerCase();
          if (title.indexOf(filterName) === -1 && name.indexOf(filterName) === -1) {
            return false;
          }
        }
        return true;
      })
      .map(item => ({
        id: `window:${item.id}:0`,
        title: item.title || '',
        appName: item.appName || '',
        ownerName: item.appName || '',
        bundleId: item.bundleId || '',
        pid: typeof item.pid === 'number' ? item.pid : undefined,
        isOnScreen: true,
      }));
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Failed to enumerate Windows windows via PowerShell:', error);
    return [];
  }
}

async function enumerateWindowsLinux(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lp'], { maxBuffer: 10 * 1024 * 1024 });
    const lines = stdout.split('\n').map(line => line.trim()).filter(Boolean);
    const filterBundle = normalizeFilterValue(filter.bundleId);
    const filterName = normalizeFilterValue(filter.appName);
    const windows: EnumeratedWindow[] = [];

    for (const line of lines) {
      const parts = line.split(/\s+/, 5);
      if (parts.length < 5) continue;
      const [hexId, , pidStr, , titlePart] = parts;
      const title = titlePart || '';
      const pid = parseInt(pidStr, 10);
      const windowId = `window:${parseInt(hexId, 16)}:0`;
      let appName = '';
      if (!Number.isNaN(pid)) {
        try {
          const comm = await fs.readFile(path.join('/proc', String(pid), 'comm'), 'utf8');
          appName = comm.trim();
        } catch {
          try {
            const cmd = await fs.readFile(path.join('/proc', String(pid), 'cmdline'), 'utf8');
            appName = cmd.split('\u0000')[0];
          } catch {
            appName = '';
          }
        }
      }
      const bundleId = appName;
      const loweredTitle = title.toLowerCase();
      const loweredApp = appName.toLowerCase();
      if (filterBundle && loweredApp.indexOf(filterBundle) === -1 && loweredTitle.indexOf(filterBundle) === -1) {
        continue;
      }
      if (filterName && loweredTitle.indexOf(filterName) === -1 && loweredApp.indexOf(filterName) === -1) {
        continue;
      }
      windows.push({
        id: windowId,
        title,
        appName,
        ownerName: appName,
        bundleId,
        pid: Number.isNaN(pid) ? undefined : pid,
        isOnScreen: true,
        isFrontmost: false,
      });
    }

    return windows;
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Failed to enumerate Linux windows via wmctrl:', error);
    return [];
  }
}
