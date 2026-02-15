/**
 * Shared utilities for running Python processes with bundled Python.
 *
 * When the app is packaged, Python venvs use symlinks that point to
 * bundled python-build-standalone. This requires PYTHONHOME to be set
 * for Python to find its standard library.
 *
 * In development mode we still prefer bundled Python when available so
 * extracted venvs behave the same as packaged app runs.
 */

import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from './path-manager';

/**
 * Get the bundled Python home directory for PYTHONHOME environment variable.
 * Required for python-build-standalone distributions to find their stdlib.
 * Returns undefined only when bundled standalone Python is unavailable.
 */
export function getBundledPythonHome(): string | undefined {
  return PathManager.getBundledPythonHomePath();
}

/**
 * Get environment variables for Python processes, including PYTHONHOME if needed.
 * Use this when spawning any Python process from venvs.
 */
export function getPythonEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const pythonHome = getBundledPythonHome();
  if (pythonHome) {
    env.PYTHONHOME = pythonHome;
  }
  if (process.platform === 'win32') {
    // Ensure UTF-8 IO to avoid Windows charmap decode errors in Python stdio.
    env.PYTHONUTF8 = '1';
    env.PYTHONIOENCODING = 'utf-8';
  }
  return env;
}

/**
 * Get the Python path for a specific venv.
 */
export function getVenvPythonPath(venvName: string): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(PathManager.getPythonVenvsPath(), venvName, binDir, pythonBin);
}

/**
 * Check if a venv exists and has a Python binary.
 */
export function isVenvReady(venvName: string): boolean {
  const pythonPath = getVenvPythonPath(venvName);
  return fs.existsSync(pythonPath);
}

/**
 * Get the bundled Python 3.11 executable path.
 * Returns the path if it exists, or undefined if not available.
 */
function getBundledPython311(): string | undefined {
  const pythonHome = PathManager.getBundledPythonHomePath();
  if (!pythonHome) {
    return undefined;
  }
  return process.platform === 'win32'
    ? path.join(pythonHome, 'python.exe')
    : path.join(pythonHome, 'bin', 'python3.11');
}

/**
 * Find Python 3.11 or 3.12 - prefers bundled version, falls back to system.
 * Returns the path to the Python executable, or undefined if not found.
 * Accepts 3.11 or 3.12 for ML package compatibility.
 */
function findPython311(): string | undefined {
  // First, try bundled Python (preferred)
  const bundled = getBundledPython311();
  if (bundled) {
    return bundled;
  }

  // Packaged builds must not fall back to system Python.
  if (!PathManager.isDevMode()) {
    return undefined;
  }

  // Fall back to system Python 3.11 or 3.12
  const { execSync } = require('child_process');
  const currentPlatform = process.platform;

  // Candidate paths to check - try 3.12 first (more common now), then 3.11
  const candidates: string[] = [];

  if (currentPlatform === 'win32') {
    // Windows: check common installation locations
    const appData = process.env.LOCALAPPDATA || '';
    const userProfile = process.env.USERPROFILE || '';
    candidates.push(
      // py launcher (most reliable on Windows) - try 3.12 first, then 3.11
      'py -3.12',
      'py -3.11',
      // Scoop - 3.12
      path.join(userProfile, 'scoop', 'apps', 'python', 'current', 'python.exe'),
      path.join(userProfile, 'scoop', 'apps', 'python312', 'current', 'python.exe'),
      path.join(userProfile, 'scoop', 'apps', 'python311', 'current', 'python.exe'),
      // Windows Store / Microsoft Store
      path.join(appData, 'Programs', 'Python', 'Python312', 'python.exe'),
      path.join(appData, 'Programs', 'Python', 'Python311', 'python.exe'),
      // Standard installer locations
      'C:\\Python312\\python.exe',
      'C:\\Python311\\python.exe',
      'C:\\Program Files\\Python312\\python.exe',
      'C:\\Program Files\\Python311\\python.exe',
      'C:\\Program Files (x86)\\Python312\\python.exe',
      'C:\\Program Files (x86)\\Python311\\python.exe'
    );
  } else if (currentPlatform === 'darwin') {
    // macOS: Homebrew and system locations
    candidates.push(
      '/opt/homebrew/opt/python@3.12/bin/python3.12',
      '/opt/homebrew/opt/python@3.11/bin/python3.11',
      '/opt/homebrew/bin/python3.12',
      '/opt/homebrew/bin/python3.11',
      '/usr/local/opt/python@3.12/bin/python3.12',
      '/usr/local/opt/python@3.11/bin/python3.11',
      '/usr/local/bin/python3.12',
      '/usr/local/bin/python3.11',
      '/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12',
      '/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11'
    );
  } else {
    // Linux
    candidates.push(
      '/usr/bin/python3.12',
      '/usr/bin/python3.11',
      '/usr/local/bin/python3.12',
      '/usr/local/bin/python3.11'
    );
  }

  for (const candidate of candidates) {
    try {
      // Handle 'py -3.XX' launcher syntax
      if (candidate.startsWith('py ')) {
        const result = execSync(`${candidate} --version`, { encoding: 'utf-8', timeout: 5000 });
        if (result.includes('3.11') || result.includes('3.12')) {
          // Get actual path from py launcher
          const pathResult = execSync(`${candidate} -c "import sys; print(sys.executable)"`, {
            encoding: 'utf-8',
            timeout: 5000,
          }).trim();
          return pathResult;
        }
      } else if (fs.existsSync(candidate)) {
        const result = execSync(`"${candidate}" --version`, { encoding: 'utf-8', timeout: 5000 });
        if (result.includes('3.11') || result.includes('3.12')) {
          return candidate;
        }
      }
    } catch {
      // Continue to next candidate
    }
  }

  return undefined;
}

/**
 * Fix pyvenv.cfg for cross-platform compatibility.
 * When a venv is created on one platform (e.g., macOS) and used on another (e.g., Windows),
 * the pyvenv.cfg contains hardcoded paths that don't work. This function detects and fixes that.
 * Uses Python 3.11 specifically for ML package compatibility.
 */
export function fixVenvConfig(venvName: string): void {
  const venvPath = path.join(PathManager.getPythonVenvsPath(), venvName);
  const pyvenvCfgPath = path.join(venvPath, 'pyvenv.cfg');

  if (!fs.existsSync(pyvenvCfgPath)) {
    return; // No config to fix
  }

  const content = fs.readFileSync(pyvenvCfgPath, 'utf-8');

  const readConfigValue = (key: string): string => {
    const pattern = new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'mi');
    const match = content.match(pattern);
    return match ? match[1].trim() : '';
  };

  const normalizeForCompare = (value: string): string => {
    if (!value) return '';
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };

  // Check if the config has paths for a different platform.
  const isWindowsConfig = content.includes(':\\') || content.includes('C:');
  const isMacConfig = content.includes('/opt/homebrew') || content.includes('/Users/');
  const isLinuxConfig = content.includes('/usr/') || content.includes('/home/');

  const currentPlatform = process.platform;
  const platformMismatch =
    (currentPlatform === 'win32' && !isWindowsConfig) ||
    (currentPlatform === 'darwin' && !isMacConfig && !isLinuxConfig) ||
    (currentPlatform === 'linux' && !isLinuxConfig && !isMacConfig);

  const bundledPython = getBundledPython311();
  const bundledPythonHome = bundledPython ? path.dirname(bundledPython) : '';
  const cfgHome = readConfigValue('home');
  const cfgExecutable = readConfigValue('executable');
  const bundledMismatch =
    !!bundledPython &&
    (normalizeForCompare(cfgHome) !== normalizeForCompare(bundledPythonHome) ||
      normalizeForCompare(cfgExecutable) !== normalizeForCompare(bundledPython));

  const configNeedsFix = platformMismatch || bundledMismatch;

  if (!configNeedsFix) {
    return; // Config matches current platform
  }

  // Prefer bundled Python when available so packaged runs don't drift to system interpreters.
  // Fall back to system Python only in dev if bundled Python is unavailable.
  const pythonPath = bundledPython || findPython311();
  if (!pythonPath) {
    const message = PathManager.isDevMode()
      ? `[python-env] Python 3.11/3.12 not found on system. Cannot fix venv config for ${venvName}. ` +
        'Please install Python 3.11 or 3.12 for full functionality.'
      : `[python-env] Bundled Python runtime not found. Cannot fix venv config for ${venvName}.`;
    console.warn(message);
    return;
  }

  // Get Python version from the executable
  let pythonVersion = '3.11'; // default
  try {
    const { execSync } = require('child_process');
    const versionOutput = execSync(`"${pythonPath}" --version`, {
      encoding: 'utf-8',
      timeout: 5000,
    });
    const match = versionOutput.match(/Python (\d+\.\d+\.\d+)/);
    if (match) {
      pythonVersion = match[1];
    }
  } catch {
    // Use default version
  }

  const pythonHome = path.dirname(pythonPath);

  // Generate new pyvenv.cfg content
  const newContent = [
    `home = ${pythonHome}`,
    'include-system-site-packages = false',
    `version = ${pythonVersion}`,
    `executable = ${pythonPath}`,
    `command = ${pythonPath} -m venv ${venvPath}`,
  ].join('\n');

  fs.writeFileSync(pyvenvCfgPath, newContent + '\n', 'utf-8');
  console.log(
    `[python-env] Fixed pyvenv.cfg for ${venvName} (platform: ${currentPlatform}, python: ${pythonVersion})`
  );
}

/**
 * All known Python venvs that may need cross-platform fixing.
 */
const KNOWN_VENVS = [
  'whisper',
  'whisper-diarize-local',
  'kokoro-tts',
  'vision',
  'home-assistant',
  'eventkit',
];

/**
 * Fix pyvenv.cfg for all known venvs.
 * Call this at startup to ensure venvs work on the current platform.
 */
export function fixAllVenvConfigs(): void {
  for (const venvName of KNOWN_VENVS) {
    try {
      fixVenvConfig(venvName);
    } catch (error) {
      console.warn(`[python-env] Failed to fix venv config for ${venvName}:`, error);
    }
  }
}
