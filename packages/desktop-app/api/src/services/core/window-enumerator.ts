import { promises as fs } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as os from 'os';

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
  windowNumber?: number;
}

interface WindowFilter {
  bundleId?: string;
  appName?: string;
}

const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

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

const WINDOW_CACHE_TTL_MS = 5000;
const windowCache = new Map<string, { timestamp: number; data: EnumeratedWindow[] }>();
const pendingEnumerations = new Map<string, Promise<EnumeratedWindow[]>>();

const SWIFT_WINDOW_ENUMERATOR = `import Foundation
import ApplicationServices
import AppKit

struct Bounds: Codable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

func normalized(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
        return nil
    }
    return trimmed.lowercased()
}

let env = ProcessInfo.processInfo.environment
let filterJSON = env["AGLIT_WINDOW_FILTER"] ?? "{}"
let filterData = filterJSON.data(using: .utf8) ?? Data()
var filterBundle: String? = nil
var filterApp: String? = nil
if let json = try? JSONSerialization.jsonObject(with: filterData, options: []),
   let dict = json as? [String: Any] {
    filterBundle = normalized(dict["bundleId"] as? String)
    filterApp = normalized(dict["appName"] as? String)
    if filterApp == nil, let bundle = filterBundle, let last = bundle.split(separator: ".").last {
        filterApp = String(last)
    }
}

let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let windowInfoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
var results: [[String: Any]] = []
var pidBundleCache: [Int: String] = [:]

func getBundleId(for pid: Int) -> String {
    if let cached = pidBundleCache[pid] {
        return cached
    }
    var bundleId = ""
    if let app = NSRunningApplication(processIdentifier: pid_t(pid)) {
        bundleId = app.bundleIdentifier ?? ""
    }
    pidBundleCache[pid] = bundleId
    return bundleId
}

func matchesFilter(bundleId: String, ownerName: String, title: String) -> Bool {
    if filterBundle == nil && filterApp == nil {
        return true
    }

    if let bundleFilter = filterBundle, !bundleId.isEmpty {
        let bundleLower = bundleId.lowercased()
        if bundleLower.contains(bundleFilter) || bundleFilter.contains(bundleLower) {
            return true
        }
    }

    if let appFilter = filterApp {
        let normalizedOwner = ownerName.lowercased()
        if normalizedOwner.contains(appFilter) {
            return true
        }
        if !title.isEmpty && title.lowercased().contains(appFilter) {
            return true
        }
    }

    return filterBundle == nil && filterApp == nil
}

for info in windowInfoList {
    guard let ownerName = info[kCGWindowOwnerName as String] as? String else { continue }
    let pid = info[kCGWindowOwnerPID as String] as? Int ?? 0
    let windowName = info[kCGWindowName as String] as? String ?? ""

    // Optimization: Check if ownerName matches first before expensive bundle ID lookup
    // Only fetch bundle ID if we have a bundle filter or if we can't decide by name
    var bundleIdentifier = ""
    if filterBundle != nil {
        bundleIdentifier = getBundleId(for: pid)
    } else {
        // If no bundle filter, lazy load only if needed later? 
        // Actually just cache it, it's cheap after first hit per PID
        if let cached = pidBundleCache[pid] {
            bundleIdentifier = cached
        } else {
             // Defer until we know we might need it? 
             // But matchesFilter needs it. 
             // Let's purely rely on caching to speed this up.
             bundleIdentifier = getBundleId(for: pid)
        }
    }

    if !matchesFilter(bundleId: bundleIdentifier, ownerName: ownerName, title: windowName) {
        continue
    }

    let boundsDict = info[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let x = Int(boundsDict["X"] as? Double ?? 0)
    let y = Int(boundsDict["Y"] as? Double ?? 0)
    let width = Int(boundsDict["Width"] as? Double ?? 0)
    let height = Int(boundsDict["Height"] as? Double ?? 0)
    let windowNumber = info[kCGWindowNumber as String] as? Int ?? 0
    let isOnScreen = info[kCGWindowIsOnscreen as String] as? Bool ?? false

    var entry: [String: Any] = [:]
    entry["id"] = "window:" + String(windowNumber) + ":0"
    entry["windowNumber"] = windowNumber
    entry["title"] = windowName
    entry["appName"] = ownerName
    entry["ownerName"] = ownerName
    entry["bundleId"] = bundleIdentifier
    entry["pid"] = pid
    entry["isOnScreen"] = isOnScreen
    entry["isFrontmost"] = pid == Int(frontPid)
    entry["bounds"] = ["x": x, "y": y, "width": width, "height": height]
    results.append(entry)
}

if let data = try? JSONSerialization.data(withJSONObject: results, options: []) {
    if let jsonString = String(data: data, encoding: .utf8) {
        print(jsonString)
    } else {
        print("[]")
    }
} else {
    print("[]")
}
`;

const swiftScriptCache: { path: string | null } = { path: null };

async function ensureSwiftEnumeratorScript(): Promise<string> {
  if (swiftScriptCache.path) {
    try {
      await fs.access(swiftScriptCache.path);
      return swiftScriptCache.path;
    } catch {
      swiftScriptCache.path = null;
    }
  }

  const scriptPath = path.join(os.tmpdir(), `aglit-window-enumerator-${process.pid}.swift`);
  await fs.writeFile(scriptPath, SWIFT_WINDOW_ENUMERATOR, { mode: 0o755 });
  swiftScriptCache.path = scriptPath;
  return scriptPath;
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
  console.log(`🔍 [WindowEnumerator] Starting window enumeration for filter:`, filter);
  const scriptPath = await ensureSwiftEnumeratorScript();

  const enumerationPromise = (async () => {
    try {
      const env = {
        ...process.env,
        AGLIT_WINDOW_FILTER: JSON.stringify(filter ?? {}),
      } as NodeJS.ProcessEnv;

      const execStart = performance.now();
      const { stdout } = await execFileAsync('swift', [scriptPath], {
        env,
        timeout: 8000,
        maxBuffer: 10 * 1024 * 1024,
      });
      const execTime = performance.now() - execStart;

      const parsed = stdout.trim().length ? (JSON.parse(stdout) as EnumeratedWindow[]) : [];
      console.log(
        `✅ [WindowEnumerator] Swift enumeration returned ${parsed.length} windows (exec: ${execTime.toFixed(2)}ms, total: ${Date.now() - startTime}ms)`
      );
      windowCache.set(filterKey, { timestamp: Date.now(), data: parsed });
      return parsed;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        console.error(
          '❌ [WindowEnumerator] Swift executable not found. Install Xcode Command Line Tools to enable window enumeration.'
        );
      }
      console.error('❌ [WindowEnumerator] Swift enumeration failed:', error);
      const fallback = windowCache.get(filterKey);
      if (fallback) {
        console.warn('⚠️ [WindowEnumerator] Using cached window metadata after failure');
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
        if (
          filterBundle &&
          bundle.indexOf(filterBundle) === -1 &&
          name.indexOf(filterBundle) === -1
        ) {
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
    console.warn(
      '⚠️ [WindowEnumerator] Failed to enumerate Windows windows via PowerShell:',
      error
    );
    return [];
  }
}

async function enumerateWindowsLinux(filter: WindowFilter): Promise<EnumeratedWindow[]> {
  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lp'], { maxBuffer: 10 * 1024 * 1024 });
    const lines = stdout
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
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
      if (
        filterBundle &&
        loweredApp.indexOf(filterBundle) === -1 &&
        loweredTitle.indexOf(filterBundle) === -1
      ) {
        continue;
      }
      if (
        filterName &&
        loweredTitle.indexOf(filterName) === -1 &&
        loweredApp.indexOf(filterName) === -1
      ) {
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
