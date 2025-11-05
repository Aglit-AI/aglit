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
// Increased from 2s to 30s to prevent expensive AppleScript/JXA re-execution during retries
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

// Check if Hammerspoon is available
// Cache with TTL to allow retries if initial check fails
let hammerspoonAvailable: boolean | null = null;
let hammerspoonCheckTimestamp: number = 0;
const HAMMERSPOON_CHECK_TTL_MS = 5000; // Re-check every 5 seconds if previously failed

async function isHammerspoonAvailable(): Promise<boolean> {
  const now = Date.now();

  // If we have a cached result and it's still valid, return it
  if (hammerspoonAvailable !== null) {
    // If it was successful, keep using it (no need to re-check)
    if (hammerspoonAvailable === true) {
      return true;
    }
    // If it failed, but cache is still fresh, return cached failure
    if (now - hammerspoonCheckTimestamp < HAMMERSPOON_CHECK_TTL_MS) {
      return false;
    }
    // Cache expired for failed check, retry
    console.log('🔄 [WindowEnumerator] Hammerspoon cache expired, retrying availability check');
  }

  try {
    console.log('🔍 [WindowEnumerator] Checking Hammerspoon availability with test command...');
    const startCheck = Date.now();
    await execFileAsync('hs', ['-c', 'return "ok"'], { timeout: 20000 });
    const checkDuration = Date.now() - startCheck;
    console.log(`✅ [WindowEnumerator] Hammerspoon is available (check took ${checkDuration}ms)`);
    hammerspoonAvailable = true;
    hammerspoonCheckTimestamp = now;
    return true;
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Hammerspoon check failed:', error);
    hammerspoonAvailable = false;
    hammerspoonCheckTimestamp = now;
    return false;
  }
}

async function enumerateMacWindowsHammerspoon(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  const filterBundle = normalizeFilterValue(filter.bundleId);
  const filterName = normalizeFilterValue(filter.appName);

  const lua = `
local json = require("hs.json")
local window = require("hs.window")
local application = require("hs.application")

local filterBundle = ${JSON.stringify(filterBundle)}
local filterName = ${JSON.stringify(filterName)}

local function matchesBundle(bundleId)
  if not filterBundle then return true end
  if not bundleId or bundleId == "" then return false end
  local lower = bundleId:lower()
  return lower == filterBundle or lower:find(filterBundle, 1, true)
end

local function matchesName(title, appName)
  if not filterName then return true end
  local titleLower = (title or ""):lower()
  local appLower = (appName or ""):lower()
  return titleLower:find(filterName, 1, true) or appLower:find(filterName, 1, true)
end

local results = {}
local frontmostApp = application.frontmostApplication()
local frontmostPid = frontmostApp and frontmostApp:pid() or nil

for _, win in ipairs(window.allWindows()) do
  local app = win:application()
  if app then
    local bundleId = app:bundleID() or ""
    if matchesBundle(bundleId) then
      local appName = app:name() or ""
      local title = win:title() or ""
      if matchesName(title, appName) then
        local frame = win:frame()
        local id = win:id()
        local pid = app:pid()
        table.insert(results, {
          id = id,
          title = title,
          appName = appName,
          bundleId = bundleId,
          ownerName = appName,
          pid = pid,
          isOnScreen = win:isVisible(),
          isFrontmost = (pid == frontmostPid),
          bounds = frame and {
            x = math.floor(frame.x),
            y = math.floor(frame.y),
            width = math.floor(frame.w),
            height = math.floor(frame.h)
          } or nil
        })
      end
    end
  end
end

return json.encode(results)
`;

  try {
    const { stdout } = await execFileAsync('hs', ['-c', lua], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 20000, // Allow 20s for Hammerspoon to respond
    });
    const parsed = JSON.parse(stdout || '[]');
    return parsed.map((item: any) => ({
      id: `window:${item.id}:0`,
      title: item.title || '',
      appName: item.appName || '',
      ownerName: item.ownerName || item.appName || '',
      bundleId: item.bundleId || '',
      pid: item.pid,
      isOnScreen: item.isOnScreen !== false,
      isFrontmost: item.isFrontmost === true,
      bounds: item.bounds,
    }));
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Hammerspoon enumeration failed:', error);
    return [];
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

  console.log(`🔍 [WindowEnumerator] No cache hit, checking Hammerspoon availability...`);
  // Try Hammerspoon first (much faster and more reliable than JXA/AppleScript)
  const hsCheckStart = Date.now();
  if (await isHammerspoonAvailable()) {
    console.log(`✅ [WindowEnumerator] Hammerspoon available (check took ${Date.now() - hsCheckStart}ms), using it for enumeration`);
    const hsStart = Date.now();
    const windows = await enumerateMacWindowsHammerspoon(filter);
    console.log(`🔍 [WindowEnumerator] Hammerspoon enumeration returned ${windows.length} windows (took ${Date.now() - hsStart}ms)`);
    if (windows.length > 0) {
      setCachedWindows(filter, windows);
      console.log(`✅ [WindowEnumerator] Total enumeration time: ${Date.now() - startTime}ms`);
      return windows;
    }
    // Even if empty, cache the result to avoid repeated expensive calls
    setCachedWindows(filter, windows);
    console.log(`✅ [WindowEnumerator] Total enumeration time: ${Date.now() - startTime}ms`);
    return windows;
  }

  console.log(`⚠️ [WindowEnumerator] Hammerspoon not available (check took ${Date.now() - hsCheckStart}ms), falling back to JXA/AppleScript`);

  const filterBundle = normalizeFilterValue(filter.bundleId);
  const filterName = normalizeFilterValue(filter.appName);

const script = `
ObjC.import('AppKit');
const filter = ${JSON.stringify({ bundleId: filterBundle, appName: filterName })};
function matchesBundle(bundleId) {
  if (!filter.bundleId) { return true; }
  const value = (bundleId || '').toLowerCase();
  if (value.length === 0) { return false; }
  return value === filter.bundleId || value.includes(filter.bundleId);
}
function matchesName(title, appName) {
  if (!filter.appName) { return true; }
  const lower = filter.appName;
  const titleLower = (title || '').toLowerCase();
  const appLower = (appName || '').toLowerCase();
  return titleLower.includes(lower) || appLower.includes(lower);
}
const systemEvents = Application('System Events');
const processes = systemEvents.processes.whose({ backgroundOnly: false })();
const results = [];
for (let i = 0; i < processes.length; i++) {
  const proc = processes[i];
  let bundleId = '';
  try { bundleId = proc.bundleIdentifier(); } catch (error) {}
  if (!matchesBundle(bundleId)) { continue; }
  let appName = '';
  try { appName = proc.name(); } catch (error) {}
  const windows = proc.windows();
  for (let j = 0; j < windows.length; j++) {
    const win = windows[j];
    let title = '';
    try { title = win.name(); } catch (error) {}
    if (!matchesName(title, appName)) { continue; }
    let id = null;
    try { id = win.id(); } catch (error) {}
    if (id === null || id === undefined) { continue; }
    let position = null;
    try { position = win.position(); } catch (error) {}
    let size = null;
    try { size = win.size(); } catch (error) {}
    const bounds = position && size
      ? { x: position[0], y: position[1], width: size[0], height: size[1] }
      : null;
    let frontmost = false;
    try { frontmost = win.frontmost(); } catch (error) {}
    let visible = true;
    try {
      visible = win.visible();
    } catch (error) {}
    results.push({
      id: id,
      title: title || '',
      appName: appName || '',
      ownerName: appName || '',
      bundleId: bundleId || '',
      bounds: bounds,
      visible: visible,
      frontmost: frontmost,
    });
  }
}
JSON.stringify(results);
`;

  try {
    const jxaStart = Date.now();
    console.log(`🔍 [WindowEnumerator] Attempting JXA enumeration...`);
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15000, // 15 second timeout to prevent hanging
    });
    console.log(`✅ [WindowEnumerator] JXA enumeration completed (took ${Date.now() - jxaStart}ms)`);
    const parsed = JSON.parse(stdout || '[]') as Array<{
      id: number;
      title: string;
      appName: string;
      ownerName: string;
      bundleId: string;
      bounds: { x: number; y: number; width: number; height: number } | null;
      visible: boolean;
      frontmost?: boolean;
    }>;
    const mapped = parsed
      .filter(item => typeof item.bundleId === 'string' && item.bundleId.trim().length > 0)
      .map(item => ({
        id: `window:${item.id}:0`,
        title: item.title,
        appName: item.appName,
        ownerName: item.ownerName,
        bundleId: item.bundleId || '',
        isOnScreen: item.visible !== false,
        isFrontmost: item.frontmost === true,
        bounds: item.bounds ?? undefined,
      }));
    console.log(`🔍 [WindowEnumerator] JXA returned ${mapped.length} windows after filtering`);
    if (mapped.length > 0) {
      setCachedWindows(filter, mapped);
      return mapped;
    }
    console.log(`⚠️ [WindowEnumerator] JXA returned no windows, falling back to AppleScript`);
    const asStart = Date.now();
    const fallbackResult = await enumerateMacWindowsAppleScript(filter);
    console.log(`🔍 [WindowEnumerator] AppleScript fallback returned ${fallbackResult.length} windows (took ${Date.now() - asStart}ms)`);
    // Only cache non-empty results to avoid caching "app not open yet" states
    if (fallbackResult.length > 0) {
      setCachedWindows(filter, fallbackResult);
    }
    return fallbackResult;
  } catch (error) {
    console.warn('⚠️ [WindowEnumerator] Failed to enumerate macOS windows via JXA:', error);
    const asStart = Date.now();
    console.log(`🔍 [WindowEnumerator] Attempting AppleScript fallback due to JXA error...`);
    const fallbackResult = await enumerateMacWindowsAppleScript(filter);
    console.log(`🔍 [WindowEnumerator] AppleScript fallback returned ${fallbackResult.length} windows (took ${Date.now() - asStart}ms)`);
    // Only cache non-empty results to avoid caching "app not open yet" states
    if (fallbackResult.length > 0) {
      setCachedWindows(filter, fallbackResult);
    }
    return fallbackResult;
  }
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
  set procList to every process whose background only is false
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
      timeout: 15000, // 15 second timeout to prevent hanging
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
