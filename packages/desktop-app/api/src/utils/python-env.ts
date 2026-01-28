/**
 * Shared utilities for running Python processes with bundled Python.
 *
 * When the app is packaged, Python venvs use symlinks that point to
 * bundled python-build-standalone. This requires PYTHONHOME to be set
 * for Python to find its standard library.
 *
 * In development mode, venvs use system Python and PYTHONHOME is not set.
 */

import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from './path-manager';

/**
 * Get the bundled Python home directory for PYTHONHOME environment variable.
 * Required for python-build-standalone distributions to find their stdlib.
 * Returns undefined if using system Python (dev mode).
 */
export function getBundledPythonHome(): string | undefined {
  const appPath = PathManager.getAppInstallationPath();
  const bundledPythonPath = path.join(appPath, 'python-standalone', 'python');

  // Only set PYTHONHOME if bundled Python exists
  // This allows dev mode to use system Python without interference
  const checkPath =
    process.platform === 'win32'
      ? path.join(bundledPythonPath, 'python.exe')
      : path.join(bundledPythonPath, 'bin', 'python3.11');
  if (fs.existsSync(checkPath)) {
    return bundledPythonPath;
  }
  return undefined;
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
