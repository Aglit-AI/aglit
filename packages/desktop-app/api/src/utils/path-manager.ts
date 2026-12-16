import { spawnSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execPath } from 'process';
import { assertIsolatedDevUserDataPath } from '../../../shared/user-data-isolation';
import { discoverProviderHomes } from './provider-home-discovery';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

// Global cache for expensive path lookups (survives HMR)
interface PathManagerCache {
  nodeExecutablePath: string | null;
  appInstallationPath: string | null;
  runtimeRootPath: string | null;
  claudeCliPath: string | null;
  codexCliPath: string | null;
  qwenCliPath: string | null;
  grokCliPath: string | null;
  copilotCliPath: string | null;
  initialized: boolean;
}
const PATH_CACHE_KEY = '__pathManagerCache__';
function getPathCache(): PathManagerCache {
  if (!(globalThis as any)[PATH_CACHE_KEY]) {
    (globalThis as any)[PATH_CACHE_KEY] = {
      nodeExecutablePath: null,
      appInstallationPath: null,
      runtimeRootPath: null,
      claudeCliPath: null,
      codexCliPath: null,
      qwenCliPath: null,
      grokCliPath: null,
      copilotCliPath: null,
      initialized: false,
    };
  }
  return (globalThis as any)[PATH_CACHE_KEY];
}

// Path -> file identity of a binary that answered --version. Re-running the binary on every
// lookup blocked the main thread with a subprocess for each native command.
const usableNodeBinaries = new Map<string, string>();

function isUsableNodeBinary(candidatePath: string): boolean {
  try {
    const stats = fs.statSync(candidatePath);
    if (!stats.isFile()) {
      return false;
    }
    // A replaced or retargeted binary has a different identity and is verified again.
    const identity = `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
    if (usableNodeBinaries.get(candidatePath) === identity) return true;

    const { status, signal } = spawnSync(candidatePath, ['--version'], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: 'ignore',
    });

    const usable = status === 0 && !signal;
    if (usable) usableNodeBinaries.set(candidatePath, identity);
    else usableNodeBinaries.delete(candidatePath);
    return usable;
  } catch {
    return false;
  }
}

// Codex resolves the same executable and hook directory while preparing the
// manifest and again at launch. Windows can reassign a short name when a
// directory is replaced, so check both names on disk before reusing an alias.
const windowsShortPaths = new Map<string, string>();
function resolvesToOriginalPath(original: string, alias: string): boolean {
  try {
    return fs.realpathSync.native(original) === fs.realpathSync.native(alias);
  } catch {
    return false;
  }
}

/**
 * On Windows, convert a path to its 8.3 short format to avoid issues with spaces.
 * This is important when the path will be used by external tools (like provider CLIs)
 * that may not properly handle paths with spaces.
 * Returns the original path on non-Windows platforms or if conversion fails.
 */
function getWindowsShortPath(longPath: string): string {
  if (process.platform !== 'win32') {
    return longPath;
  }

  // Only convert if path contains spaces
  if (!longPath.includes(' ')) {
    return longPath;
  }

  const cached = windowsShortPaths.get(longPath);
  if (cached) {
    if (resolvesToOriginalPath(longPath, cached)) return cached;
    windowsShortPaths.delete(longPath);
  }

  try {
    // Use cmd /c to get the short path via Windows command
    // "for %I in ("path") do @echo %~sI" returns the short path
    const result = execSync(`cmd /c for %I in ("${longPath}") do @echo %~sI`, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    const shortPath = result.trim();
    if (shortPath && resolvesToOriginalPath(longPath, shortPath)) {
      if (shortPath !== longPath && path.isAbsolute(longPath)) {
        // Session homes are unique. Bound the number retained by a long-lived app.
        if (windowsShortPaths.size >= 128) {
          const oldest = windowsShortPaths.keys().next();
          if (!oldest.done) windowsShortPaths.delete(oldest.value);
        }
        windowsShortPaths.set(longPath, shortPath);
      }
      verboseLog(
        `[PathManager] Converted long path to short path: "${longPath}" -> "${shortPath}"`
      );
      return shortPath;
    }
  } catch (error) {
    verboseLog(`[PathManager] Failed to convert path to short format: ${longPath}`, error);
  }

  return longPath;
}

type ProviderCliConfig = {
  providerId: string;
  providerName: string;
  packageSegments: string[];
  legacyRelatives: string[][];
  packageRelatives?: string[][];
  installationHint?: string;
};

export class PathManager {
  private static ensuredUserDataPath: string | undefined;

  /** Provider sources are resolved in physical-user context, before session HOME overrides. */
  static getProviderHomes() {
    const enabled = (value: string | undefined) => value === '1' || value === 'true';
    // Customer-host account reuse is an owner-authorized native setup action.
    // Ordinary path discovery must not inspect or seed the physical user's accounts.
    const managed = ['AGLIT_LOCAL_GUEST', 'AGLIT_CUSTOMER_VM_ONLY_HOST'].some(key => enabled(process.env[key]));
    return discoverProviderHomes({
      userHome: os.homedir(), appRuntimeRoot: this.getUserDataPath(),
      platform: process.platform, env: process.env, managed,
      isDirectory: candidate => {
        try { return fs.statSync(candidate).isDirectory(); } catch { return false; }
      },
      isFile: candidate => {
        try { return fs.statSync(candidate).isFile(); } catch { return false; }
      },
    });
  }

  private static legacyVenvPathLogged = false;
  private static allowLegacyVenvs(): boolean {
    const flag = process.env.AGLIT_ALLOW_LEGACY_VENVS;
    return flag === '1' || flag === 'true';
  }

  // ───────────────────────────────────────────────────────────────
  // Workspace / app install roots
  // ───────────────────────────────────────────────────────────────

  /**
   * Walk up from cwd to find a workspace root (monorepo) with "packages" and "workspaces".
   * Used for development only.
   */
  static findWorkspaceRoot(): string | null {
    let currentDir = process.cwd();
    let fallbackCandidate: string | null = null;

    while (currentDir !== path.dirname(currentDir)) {
      try {
        const hasPackages = fs.existsSync(path.join(currentDir, 'packages'));
        const packageJsonPath = path.join(currentDir, 'package.json');
        const hasPackageJson = fs.existsSync(packageJsonPath);

        if (hasPackages && hasPackageJson) {
          const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
          const workspacesField = packageJson.workspaces;
          const hasWorkspaces =
            Array.isArray(workspacesField) ||
            (typeof workspacesField === 'object' && workspacesField !== null);

          if (hasWorkspaces) {
            return currentDir;
          }

          if (!fallbackCandidate) {
            fallbackCandidate = currentDir;
          }
        }
      } catch {
        // Ignore and continue walking up
      }

      currentDir = path.dirname(currentDir);
    }

    return fallbackCandidate;
  }

  /**
   * The "installation root" for the desktop app.
   * - In dev: workspace root (if found) or cwd.
   * - In prod (macOS app): Contents/Resources of the .app bundle.
   * - Otherwise: cwd.
   * - Override via AGLIT_AI_PATH if set.
   */
  static getAppInstallationPath(): string {
    const overridePath = process.env.AGLIT_AI_PATH;
    if (overridePath) {
      const resolvedOverride = path.resolve(overridePath);
      if (fs.existsSync(resolvedOverride)) {
        return resolvedOverride;
      }
    }

    const runningInElectron = Boolean((process.versions as any)?.electron);
    const resourcesPath = process.resourcesPath ? path.resolve(process.resourcesPath) : null;
    if (runningInElectron && resourcesPath) {
      const packagedLikeDevRoot = path.join(resourcesPath, 'app.asar.unpacked', 'dist-electron');
      if (fs.existsSync(packagedLikeDevRoot)) {
        return resourcesPath;
      }
    }

    // Packaged app paths must win even when NODE_ENV is accidentally left as "development".
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = `${execPath.split('.app/Contents/')[0]}.app`;
      const bundledResourcesPath = path.join(appBundlePath, 'Contents', 'Resources');
      return bundledResourcesPath;
    }

    if (resourcesPath && fs.existsSync(resourcesPath)) {
      return resourcesPath;
    }

    if (process.env.NODE_ENV === 'development') {
      const workspaceRoot = this.findWorkspaceRoot();
      if (workspaceRoot) {
        // In dev mode, return the desktop-app package path (where python-venvs/<platform> live)
        const desktopAppPath = path.join(workspaceRoot, 'packages', 'desktop-app');
        if (fs.existsSync(desktopAppPath)) {
          return desktopAppPath;
        }
        return workspaceRoot;
      }
      return process.cwd();
    }

    // Fall back to the executable directory if we can resolve it.
    if (execPath) {
      const execDir = path.dirname(execPath);
      if (fs.existsSync(execDir)) {
        return execDir;
      }
    }

    // Fallback
    return process.cwd();
  }

  /**
   * Get the user's data directory.
   * Uses Electron's standard userData path via AGLIT_USER_DATA_PATH env var.
   *
   * Platform paths (set by Electron main process):
   * - macOS: ~/Library/Application Support/Aglit AI (or Aglit AI (Dev))
   * - Windows: %APPDATA%/Aglit AI
   * - Linux: ~/.config/Aglit AI
   *
   * Override via AGLIT_USER_DATA_PATH env var (supports ~ expansion).
   */
  static getUserDataPath(): string {
    const override = process.env.AGLIT_USER_DATA_PATH;
    let basePath: string;
    if (override) {
      // Expand ~ to home directory
      basePath = override.startsWith('~/')
        ? path.join(os.homedir(), override.slice(2))
        : override.startsWith('~')
          ? path.join(os.homedir(), override.slice(1))
          : override;
    } else {
      // Fallback: construct expected Electron userData path
      // This matches the logic in electron/main.ts getUserDataPathEarly()
      const appName = this.resolveUserDataAppName();
      if (process.platform === 'darwin') {
        basePath = path.join(os.homedir(), 'Library', 'Application Support', appName);
      } else if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
        basePath = path.join(appData, appName);
      } else {
        basePath = path.join(os.homedir(), '.config', appName);
      }
    }

    basePath = this.rewriteManagedDevUserDataPath(basePath);
    // Called on nearly every request; the profile directory is not deleted while the
    // app runs, so confirm or create it once per resolved path.
    if (basePath === PathManager.ensuredUserDataPath) return basePath;
    try {
      if (!fs.existsSync(basePath)) {
        fs.mkdirSync(basePath, { recursive: true });
        if (process.env.AGLIT_SUPPRESS_STDIO_LOGS !== '1') {
          console.log(`🗄️ [PathManager] Created user data directory: ${basePath}`);
        }
      }
      PathManager.ensuredUserDataPath = basePath;
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure user data directory ${basePath}:`, error);
    }

    return basePath;
  }

  /** Shared by generations of one runtime data owner, never by DEV and PROD. */
  static getActiveProviderInvocationsDir(): string {
    return (
      process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR?.trim() ||
      path.join(this.getUserDataPath(), 'runtime', 'active-provider-invocations')
    );
  }

  /**
   * Get the Claude CLI config directory used by the app.
   * Keeping credentials in userData prevents cross-app account leakage.
   */
  static getClaudeConfigDir(): string {
    const configDir = path.join(this.getUserDataPath(), 'claude');
    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Claude config dir ${configDir}:`, error);
    }
    return configDir;
  }

  /**
   * Get a dedicated HOME directory for Codex CLI under userData.
   * Codex stores state in ~/.codex and ~/.config/codex relative to HOME.
   */
  static getCodexHomeDir(): string {
    const homeDir = path.join(this.getUserDataPath(), 'codex-home');
    try {
      if (!fs.existsSync(homeDir)) {
        fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Codex home dir ${homeDir}:`, error);
    }
    return homeDir;
  }

  static getCodexConfigDir(): string {
    const configDir = path.join(this.getCodexHomeDir(), '.codex');
    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Codex config dir ${configDir}:`, error);
    }
    return configDir;
  }

  static getCodexXdgConfigDir(): string {
    const xdgDir = path.join(this.getCodexHomeDir(), '.config');
    const codexXdgDir = path.join(xdgDir, 'codex');
    try {
      if (!fs.existsSync(codexXdgDir)) {
        fs.mkdirSync(codexXdgDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Codex XDG config dir ${codexXdgDir}:`, error);
    }
    return codexXdgDir;
  }

  /**
   * Get a dedicated HOME directory for Qwen CLI under userData.
   * Qwen typically stores auth/settings under ~/.qwen.
   */
  static getQwenHomeDir(): string {
    const homeDir = path.join(this.getUserDataPath(), 'qwen-home');
    try {
      if (!fs.existsSync(homeDir)) {
        fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Qwen home dir ${homeDir}:`, error);
    }
    return homeDir;
  }

  static getQwenConfigDir(): string {
    const configDir = path.join(this.getQwenHomeDir(), '.qwen');
    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Qwen config dir ${configDir}:`, error);
    }
    return configDir;
  }

  /**
   * Get the GitHub Copilot CLI config directory used by the app.
   * Keep Copilot auth/config scoped to userData for consistent desktop behavior.
   */
  /**
   * Dedicated GROK_HOME used by the app-managed Grok login flow.
   * Session invocations use a session-scoped GROK_HOME and seed auth from here
   * (then ~/.grok) so host CLI credentials still work.
   */
  static getGrokHomeDir(): string {
    const homeDir = path.join(this.getUserDataPath(), 'grok-home');
    try {
      if (!fs.existsSync(homeDir)) {
        fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Grok home dir ${homeDir}:`, error);
    }
    return homeDir;
  }

  static getCopilotConfigDir(): string {
    const configDir = path.join(this.getUserDataPath(), '.copilot');
    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Copilot config dir ${configDir}:`, error);
    }
    return configDir;
  }

  /**
   * Expand tilde (~) to the user's home directory.
   * Works cross-platform (Unix uses ~, Windows uses USERPROFILE).
   * Also normalizes path separators for the current platform.
   *
   * @param inputPath Path that may contain ~ prefix
   * @returns Expanded and normalized path
   */
  static expandTilde(inputPath: string): string {
    if (!inputPath) return inputPath;

    let expanded = inputPath;
    if (expanded.startsWith('~/')) {
      expanded = path.join(os.homedir(), expanded.slice(2));
    } else if (expanded.startsWith('~\\')) {
      expanded = path.join(os.homedir(), expanded.slice(2));
    } else if (expanded === '~') {
      expanded = os.homedir();
    }

    // Normalize path separators for current platform
    return path.normalize(expanded);
  }

  /**
   * Get the path where Python virtual environments should be stored.
   * In production, venvs are extracted to user data directory (writable, persists across updates).
   * In development, venvs are in the package root.
   */
  static getPythonVenvsPath(): string {
    const explicitDest = (process.env.AGLIT_VENV_DEST_PATH || '').trim();
    if (explicitDest.length > 0) {
      return path.resolve(this.expandTilde(explicitDest));
    }

    // Use userData in dev to avoid cross-OS sync collisions on python-venvs.
    const basePath = this.getUserDataPath();
    const runtimeChannel = this.resolveRuntimeChannel();
    const runtimeChannelPath = path.join(
      basePath,
      'python-venvs',
      runtimeChannel,
      process.platform
    );
    if (fs.existsSync(runtimeChannelPath)) {
      return runtimeChannelPath;
    }

    const platformPath = path.join(basePath, 'python-venvs', process.platform);
    if (fs.existsSync(platformPath)) {
      return platformPath;
    }

    const knownChannels = Array.from(new Set([runtimeChannel, 'dev', 'prod', 'canary']));
    for (const channel of knownChannels) {
      const candidate = path.join(basePath, 'python-venvs', channel, process.platform);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    const legacyPath = path.join(basePath, 'python-venvs');
    if (this.allowLegacyVenvs() && this.isLegacyVenvPathUsable(legacyPath)) {
      if (!this.legacyVenvPathLogged && process.env.AGLIT_SUPPRESS_STDIO_LOGS !== '1') {
        console.warn(
          `⚠️ [PathManager] Using legacy venv path at ${legacyPath}. ` +
            `Move venvs to ${platformPath} for per-OS isolation.`
        );
        this.legacyVenvPathLogged = true;
      }
      return legacyPath;
    }

    return runtimeChannelPath;
  }

  private static resolveRuntimeChannel(): string {
    const explicit = (process.env.AGLIT_RUNTIME_CHANNEL || '').trim().toLowerCase();
    if (explicit) {
      if (explicit === 'development') return 'dev';
      if (explicit === 'production' || explicit === 'stable' || explicit === 'latest')
        return 'prod';
      if (explicit === 'beta' || explicit === 'alpha' || explicit === 'preview') return 'canary';
      return explicit.replace(/[^a-z0-9_-]/g, '');
    }

    if (this.isDevMode()) {
      return 'dev';
    }

    const updateChannel = (process.env.AGLIT_UPDATE_CHANNEL || '').trim().toLowerCase();
    if (
      updateChannel &&
      !['latest', 'stable', 'prod', 'production', 'default'].includes(updateChannel)
    ) {
      return 'canary';
    }

    const userDataPath = (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase();
    if (userDataPath.includes('canary')) {
      return 'canary';
    }

    return 'prod';
  }

  private static isLegacyVenvPathUsable(legacyPath: string): boolean {
    if (!fs.existsSync(legacyPath)) {
      return false;
    }

    const entries = fs.readdirSync(legacyPath, { withFileTypes: true });
    const expectedSubdir = process.platform === 'win32' ? 'Scripts' : 'bin';
    const expectedBins = process.platform === 'win32' ? ['python.exe'] : ['python3', 'python'];

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const binDir = path.join(legacyPath, entry.name, expectedSubdir);
      for (const bin of expectedBins) {
        if (fs.existsSync(path.join(binDir, bin))) {
          return true;
        }
      }
    }

    return false;
  }

  // ───────────────────────────────────────────────────────────────
  // Logs / self-automation config
  // ───────────────────────────────────────────────────────────────

  /**
   * Detect development mode for logging purposes.
   * Uses NODE_ENV and path-based detection to separate dev and production logs.
   */
  /**
   * Shared development data is routed through the packaged runtime's authenticated
   * API by dev-user-data.js. The flag never grants a dev process direct access to
   * production SQLite, provider state, or supervisor discovery files.
   */
  static shouldUsePackagedUserDataInDev(): boolean {
    const explicit = process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA?.trim().toLowerCase();
    if (explicit === '0' || explicit === 'false' || explicit === 'no') {
      return false;
    }
    return explicit === '1' || explicit === 'true' || explicit === 'yes';
  }

  static resolveUserDataAppName(): string {
    if (this.isDevMode()) {
      return 'Aglit AI (Dev)';
    }
    return 'Aglit AI';
  }

  static packagedUserDataPath(): string {
    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
    }
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      return path.join(appData, 'Aglit AI');
    }
    return path.join(os.homedir(), '.config', 'Aglit AI');
  }

  static isDevUserDataDirectory(userDataPath: string): boolean {
    const normalized = path.resolve(userDataPath).replace(/[\\/]+$/, '');
    return normalized.endsWith(`${path.sep}Aglit AI (Dev)`);
  }

  /** Reject cross-runtime session writes, including symlink escapes, before provider setup. */
  static assertRuntimeOwnedSessionPath(sessionPath: string): void {
    const ownerRoot = fs.realpathSync(this.getUserDataPath());
    const resolvedSession = fs.realpathSync(sessionPath);
    const relative = path.relative(ownerRoot, resolvedSession);
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('Provider session must belong to the current runtime data owner');
    }
  }

  static rewriteManagedDevUserDataPath(userDataPath: string): string {
    if (this.isDevMode()) {
      assertIsolatedDevUserDataPath(userDataPath, this.packagedUserDataPath());
    }
    return userDataPath;
  }

  static isDevMode(): boolean {
    if (process.env.NODE_ENV === 'production') return false;
    if (process.env.NODE_ENV === 'development') return true;

    const execPathStr = execPath || process.argv[0] || '';

    // Dev Electron binary lives inside node_modules (e.g.,
    // node_modules/electron/dist/Electron.app/Contents/MacOS/Electron).
    // Check this BEFORE the .app bundle check to avoid false negatives
    // on macOS where the dev binary is also inside an .app structure.
    if (execPathStr.includes('node_modules') || execPathStr.includes('dist-electron')) return true;

    // If running from a bundled .app, it's production
    if (execPathStr.includes('.app/Contents/MacOS/')) return false;

    try {
      const execDir = path.dirname(execPathStr);
      const appAsarPath = path.join(execDir, 'resources', 'app.asar');
      if (fs.existsSync(appAsarPath)) {
        return false;
      }
    } catch {
      // Ignore filesystem errors and fall back to dev detection.
    }

    // Default to development for safety
    return true;
  }

  static getDesktopLogDirectory(): string {
    const override = process.env.AGLIT_DESKTOP_LOG_DIR;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }

    // Use consistent app name for dev/prod separation
    const appName = this.isDevMode() ? 'Aglit AI (Dev)' : 'Aglit AI';

    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Logs', appName);
    }

    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      return path.join(localAppData, appName, 'logs');
    }

    return path.join(this.getUserDataPath(), 'logs');
  }

  /**
   * Diagnostics owned by one app profile (Production, Staging or Dev): `<userData>/logs`.
   * The shared desktop log folder is named for Production, so Staging profiles landed there.
   */
  static getProfileDiagnosticsDirectory(): string {
    const override = process.env.AGLIT_DESKTOP_LOG_DIR;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }
    return path.join(this.getUserDataPath(), 'logs');
  }

  static getHelperLogDirectory(): string {
    const override = process.env.AGLIT_DESKTOP_LOG_DIR;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }
    if (this.isDevMode()) {
      return path.join(this.getUserDataPath(), 'logs');
    }
    return this.getDesktopLogDirectory();
  }

  static readonly MANAGED_STARTUP_LOG_MAX_BYTES = 8 * 1024 * 1024;
  static readonly MANAGED_STARTUP_LOG_COPY_MAX_BYTES = 32 * 1024 * 1024;

  /**
   * launchd keeps stdout/stderr FDs open on managed-startup.*.log. Rename does not
   * stop writes; truncate the same inode. Skip copying files that are already too
   * large to duplicate on a memory-tight guest.
   */
  static rotateInPlaceLogIfOversized(
    filePath: string,
    maxBytes = PathManager.MANAGED_STARTUP_LOG_MAX_BYTES
  ): void {
    try {
      const stats = fs.statSync(filePath);
      if (!stats.isFile() || stats.size < maxBytes) {
        return;
      }
      if (stats.size <= PathManager.MANAGED_STARTUP_LOG_COPY_MAX_BYTES) {
        const rotatedPath = `${filePath}.1`;
        fs.rmSync(rotatedPath, { force: true });
        fs.copyFileSync(filePath, rotatedPath);
      } else {
        console.warn(
          `[PathManager] Truncating oversized log without backup path=${filePath} sizeBytes=${stats.size}`
        );
      }
      fs.truncateSync(filePath, 0);
    } catch {
      // File may not exist yet; launchd creates it on first write.
    }
  }

  static rotateManagedStartupLogs(maxBytes = PathManager.MANAGED_STARTUP_LOG_MAX_BYTES): void {
    const logDir = this.getHelperLogDirectory();
    this.rotateInPlaceLogIfOversized(path.join(logDir, 'managed-startup.out.log'), maxBytes);
    this.rotateInPlaceLogIfOversized(path.join(logDir, 'managed-startup.err.log'), maxBytes);
  }

  static normalizeSelfAutomationAppId(value?: string | null): string {
    const raw = (value ?? '').trim().toLowerCase();
    if (!raw) {
      return 'default';
    }
    const sanitized = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    return sanitized.length > 0 ? sanitized : 'default';
  }

  static getSelfAutomationDirectory(): string {
    const userDataPath = this.getUserDataPath();
    const directory = path.join(userDataPath, 'self-automation');
    try {
      if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
      }
    } catch (error) {
      console.warn(
        `⚠️ [PathManager] Failed to ensure self-automation directory ${directory}:`,
        error
      );
    }
    return directory;
  }

  static getSelfAutomationConfigPath(appId?: string | null): string {
    const sanitizedId = this.normalizeSelfAutomationAppId(appId);
    const directory = this.getSelfAutomationDirectory();
    return path.join(directory, `${sanitizedId}.json`);
  }

  // Electron automation aliases (preferred naming).
  static normalizeElectronAutomationAppId(value?: string | null): string {
    return this.normalizeSelfAutomationAppId(value);
  }

  static getElectronAutomationDirectory(): string {
    return this.getSelfAutomationDirectory();
  }

  static getElectronAutomationConfigPath(appId?: string | null): string {
    return this.getSelfAutomationConfigPath(appId);
  }

  // ───────────────────────────────────────────────────────────────
  // General resource resolution (dev + prod)
  // ───────────────────────────────────────────────────────────────

  /**
   * Candidate "roots" to search for bundled files (resources, dist-electron, node_modules).
   * - App installation path (resources in prod / workspace in dev)
   * - cwd
   * - process.resourcesPath (Electron prod)
   */
  private static getInstallationSearchRoots(): string[] {
    const candidates = new Set<string>();
    const installPath = this.getAppInstallationPath();
    if (installPath) {
      candidates.add(path.resolve(installPath));
      // In dev mode, also check packages/desktop-app under workspace root
      const desktopAppPath = path.join(installPath, 'packages', 'desktop-app');
      if (fs.existsSync(desktopAppPath)) {
        candidates.add(path.resolve(desktopAppPath));
      }
    }
    // In dev mode, the workspace root (where pnpm hoists node_modules) may
    // differ from the installPath (packages/desktop-app). Add it explicitly.
    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      candidates.add(path.resolve(workspaceRoot));
    }
    candidates.add(path.resolve(process.cwd()));
    if (this.shouldUseResourcesPath(process.resourcesPath)) {
      candidates.add(path.resolve(process.resourcesPath!));
    }

    const expanded = new Set<string>();
    const pushCandidate = (value: string | null | undefined) => {
      if (value) {
        expanded.add(path.resolve(value));
      }
    };

    for (const base of candidates) {
      pushCandidate(base);
      pushCandidate(path.join(base, 'app'));
      // app.asar / app.asar.unpacked for Electron packaging
      pushCandidate(path.join(base, 'app.asar.unpacked'));
      pushCandidate(path.join(base, 'app.asar'));
      // Common Resources paths
      pushCandidate(path.join(base, '..'));
      pushCandidate(path.join(base, '..', 'Resources'));
      pushCandidate(path.join(base, '..', '..', 'Resources'));
      pushCandidate(path.join(base, 'Contents', 'Resources'));
    }

    return Array.from(expanded).filter(
      (candidate, index, array) => array.indexOf(candidate) === index
    );
  }

  private static shouldUseResourcesPath(resourcesPath?: string | null): boolean {
    if (!resourcesPath) {
      return false;
    }

    const resolved = path.resolve(resourcesPath);

    // Running inside Electron always expects resourcesPath to be meaningful.
    if ((process.versions as any)?.electron) {
      return true;
    }

    // Some plain Node runtimes (e.g. Homebrew) expose resourcesPath pointing
    // to global install directories. Ignore those unless they clearly contain
    // Aglit app artifacts.
    const aglitMarkers = [
      path.join(resolved, 'app.asar'),
      path.join(resolved, 'app.asar.unpacked'),
      path.join(resolved, 'dist-electron'),
      path.join(resolved, 'desktop-app'),
      path.join(resolved, 'runtime'),
    ];

    return aglitMarkers.some(marker => fs.existsSync(marker));
  }

  static getBundledResourceCandidates(relatives: Array<string | string[]> | string): string[] {
    const roots = this.getInstallationSearchRoots();
    const relativeList = Array.isArray(relatives) ? relatives : [relatives];
    const normalizedRelatives = relativeList.map(relative => {
      if (Array.isArray(relative)) {
        return relative;
      }
      return relative.split(/[\/]+/).filter(segment => segment.length > 0);
    });

    const candidates = new Set<string>();
    for (const root of roots) {
      for (const relativeSegments of normalizedRelatives) {
        const candidate = path.join(root, ...relativeSegments);
        candidates.add(candidate);
      }
    }

    return Array.from(candidates);
  }

  static getDesktopResourcesPath(...segments: string[]): string {
    const resourceRoot = this.getCanonicalDesktopResourceRoot();
    if (resourceRoot) {
      return path.resolve(path.join(resourceRoot, ...segments));
    }

    // Fallback diagnostics for unexpected environments.
    const candidates = this.getBundledResourceCandidates([['resources', ...segments]]);
    throw new Error(`Desktop resources not found.\n` + `Paths checked:\n${candidates.join('\n')}`);
  }

  /**
   * Resolve the canonical resource root that contains desktop extraResources.
   *
   * Canonical relative layout under this root:
   * - python-standalone/python
   * - python-venvs/<platform>
   * - assets
   *
   * Runtime roots:
   * - Packaged/quick-package: process.resourcesPath
   * - Local dev: packages/desktop-app/resources
   */
  static getCanonicalDesktopResourceRoot(): string | undefined {
    const hasMarker = (root: string): boolean => {
      return (
        fs.existsSync(path.join(root, 'python-standalone')) ||
        fs.existsSync(path.join(root, 'python-venvs')) ||
        fs.existsSync(path.join(root, 'assets'))
      );
    };

    // Packaged app (and quick packaged app runs) should resolve from Resources.
    if (this.shouldUseResourcesPath(process.resourcesPath)) {
      const candidate = path.resolve(process.resourcesPath!);
      if (hasMarker(candidate)) {
        return candidate;
      }
    }

    // Dev app root (packages/desktop-app) sometimes already acts as resource root.
    const appPath = path.resolve(this.getAppInstallationPath());
    if (hasMarker(appPath)) {
      return appPath;
    }

    // Typical dev layout: packages/desktop-app/resources
    const appResources = path.join(appPath, 'resources');
    if (hasMarker(appResources)) {
      return appResources;
    }

    // Fallback when called from tooling outside package cwd.
    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      const workspaceResources = path.join(workspaceRoot, 'packages', 'desktop-app', 'resources');
      if (hasMarker(workspaceResources)) {
        return workspaceResources;
      }
    }

    return undefined;
  }

  /**
   * Candidate PYTHONHOME roots for bundled python-build-standalone.
   * We intentionally search both direct and nested resource layouts so the
   * same resolution works for dev, packaged app, and staged runtime folders.
   */
  static getBundledPythonHomeCandidates(): string[] {
    const resourceRoot = this.getCanonicalDesktopResourceRoot();
    if (!resourceRoot) {
      return [];
    }

    // Canonical location under resolved resource root.
    return [path.resolve(path.join(resourceRoot, 'python-standalone', 'python'))];
  }

  /**
   * Resolve the canonical runtime root containing unpacked app code.
   *
   * Canonical relative layout under this root:
   * - dist-electron/runtime/<node>
   * - dist-electron/desktop-app/scripts/*
   * - dist-electron/desktop-app/bin/*
   * - node_modules/<provider-cli>/*
   *
   * Runtime roots:
   * - Packaged/quick-package: <Resources>/app.asar.unpacked
   * - Local dev: packages/desktop-app
   */
  static getCanonicalRuntimeRoot(): string | undefined {
    const resolveRuntimeRootCandidate = (candidate: string): string | undefined =>
      this.resolveRuntimeRootCandidate(candidate);

    // In local dev we emulate a packaged runtime root under a temp directory so provider CLIs and
    // other packaged-only paths (dist-electron/, node_modules/) can be resolved from non-Electron
    // processes (API server, scripts, tests).
    const resolveDevRuntimeEmulationRoot = (): string | undefined => {
      if (process.env.NODE_ENV === 'production') {
        return undefined;
      }

      const getDefaultBaseDirectory = (): string => {
        if (process.platform === 'win32') {
          const localAppData =
            process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
          return path.join(localAppData, 'Aglit AI (Dev)', 'runtime-emulation');
        }

        // Keep dev runtime emulation aligned with prepare-dev-runtime-emulation.js.
        // Falling back to /tmp here can miss the valid project-local cache and
        // cause false "missing runtime markers" crashes after stale overrides.
        const workspaceRoot = this.findWorkspaceRoot();
        if (workspaceRoot) {
          return path.join(workspaceRoot, 'packages', 'desktop-app', '.cache', 'runtime-emulation');
        }

        return path.join(os.tmpdir(), 'aglit-ai-dev-runtime-emulation');
      };

      const baseDir = path.resolve(
        (process.env.AGLIT_DEV_RUNTIME_ROOT_BASE ||
          process.env.AGLIT_RUNTIME_ROOT_BASE ||
          getDefaultBaseDirectory()) as string
      );

      const pointerPath = path.join(baseDir, 'current-runtime.txt');
      const tryCandidate = (candidate: string): string | undefined => {
        const resolved = resolveRuntimeRootCandidate(candidate);
        if (resolved) {
          this.invalidateRuntimeExecutableCacheIfRootChanged(resolved);
          process.env.AGLIT_RUNTIME_ROOT = resolved;
          return resolved;
        }
        return undefined;
      };

      // Fast path: pointer file written by prepare-dev-runtime-emulation.js
      try {
        if (fs.existsSync(pointerPath)) {
          const raw = fs.readFileSync(pointerPath, 'utf8').split('\n')[0]?.trim();
          if (raw) {
            const resolved = tryCandidate(raw);
            if (resolved) return resolved;
          }
        }
      } catch {
        // Ignore and fall through to directory scan.
      }

      // Best-effort: pick newest runtime-v* directory if pointer is missing/stale.
      try {
        if (!fs.existsSync(baseDir)) return undefined;
        const entries = fs
          .readdirSync(baseDir, { withFileTypes: true })
          .filter(ent => ent.isDirectory() && ent.name.startsWith('runtime-v'))
          .map(ent => {
            const full = path.join(baseDir, ent.name);
            let mtimeMs = 0;
            try {
              mtimeMs = fs.statSync(full).mtimeMs;
            } catch {
              mtimeMs = 0;
            }
            return { full, mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);

        for (const entry of entries) {
          const candidate = path.join(entry.full, 'app.asar.unpacked');
          const resolved = tryCandidate(candidate);
          if (resolved) return resolved;
        }
      } catch {
        // Ignore.
      }

      return undefined;
    };

    const runtimeRootOverride = (process.env.AGLIT_RUNTIME_ROOT || '').trim();
    if (runtimeRootOverride) {
      const resolvedOverride = path.resolve(runtimeRootOverride);
      const resolvedRuntimeRoot = resolveRuntimeRootCandidate(resolvedOverride);
      if (resolvedRuntimeRoot) {
        this.invalidateRuntimeExecutableCacheIfRootChanged(resolvedRuntimeRoot);
        return resolvedRuntimeRoot;
      }

      // In local dev we sometimes race the dev-runtime-emulation builder (or encounter a stale temp
      // folder). Prefer falling back to the dev emulated runtime root instead of crashing the app.
      if (process.env.NODE_ENV !== 'production') {
        const emulated = resolveDevRuntimeEmulationRoot();
        if (emulated) {
          // eslint-disable-next-line no-console
          console.warn(
            `[PathManager] Ignoring invalid AGLIT_RUNTIME_ROOT override and falling back to dev runtime root: ${resolvedOverride} -> ${emulated}`
          );
          return emulated;
        }
      }

      throw new Error(
        `Configured runtime root does not contain required runtime markers: ${resolvedOverride}`
      );
    }

    if (this.shouldUseResourcesPath(process.resourcesPath)) {
      const resourcesRuntimeRoot = resolveRuntimeRootCandidate(
        path.resolve(process.resourcesPath!)
      );
      if (resourcesRuntimeRoot) {
        this.invalidateRuntimeExecutableCacheIfRootChanged(resourcesRuntimeRoot);
        process.env.AGLIT_RUNTIME_ROOT = resourcesRuntimeRoot;
        return resourcesRuntimeRoot;
      }
    }

    // Best-effort dev fallback for contexts that don't have process.resourcesPath
    // (e.g. helper scripts, dev servers, tests).
    if (process.env.NODE_ENV !== 'production') {
      const emulated = resolveDevRuntimeEmulationRoot();
      if (emulated) return emulated;
    }

    return undefined;
  }

  private static resolveRuntimeRootCandidate(candidate: string): string | undefined {
    const resolved = path.resolve(candidate);
    const baseName = path.basename(resolved).toLowerCase();
    const candidates =
      baseName === 'resources'
        ? [path.join(resolved, 'app.asar.unpacked'), path.join(resolved, 'app')]
        : baseName === 'app.asar'
          ? [path.join(path.dirname(resolved), 'app.asar.unpacked')]
          : baseName === 'app.asar.unpacked'
            ? [resolved, path.join(path.dirname(resolved), 'app')]
            : [resolved];

    for (const runtimeRoot of candidates) {
      const hasDist = fs.existsSync(path.join(runtimeRoot, 'dist-electron'));
      const hasNodeModules = fs.existsSync(path.join(runtimeRoot, 'node_modules'));
      if (hasDist && hasNodeModules) {
        return runtimeRoot;
      }
    }

    return undefined;
  }

  static getCanonicalRuntimeRootOrThrow(): string {
    const runtimeRoot = this.getCanonicalRuntimeRoot();
    if (!runtimeRoot) {
      throw new Error(
        'Runtime root could not be resolved. Set AGLIT_RUNTIME_ROOT or reinstall the desktop app.'
      );
    }
    return runtimeRoot;
  }

  static getRuntimePath(...segments: string[]): string {
    const runtimeRoot = this.getCanonicalRuntimeRootOrThrow();
    return path.resolve(path.join(runtimeRoot, ...segments));
  }

  static getRuntimeScriptCandidates(scriptName: string): string[] {
    try {
      return [this.getRuntimePath('dist-electron', 'desktop-app', 'scripts', scriptName)];
    } catch {
      return [];
    }
  }

  static getRuntimeScriptPath(scriptName: string): string | null {
    const candidates = this.getRuntimeScriptCandidates(scriptName);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Resolve bundled PYTHONHOME if available.
   * Returns undefined when no bundled standalone Python is present.
   */
  static getBundledPythonHomePath(): string | undefined {
    const checkBin = process.platform === 'win32' ? 'python.exe' : path.join('bin', 'python3.11');
    for (const candidate of this.getBundledPythonHomeCandidates()) {
      if (fs.existsSync(path.join(candidate, checkBin))) {
        return candidate;
      }
    }
    return undefined;
  }

  // ───────────────────────────────────────────────────────────────
  // MCP standalone server (no ~/.aglit-ai copy)
  // ───────────────────────────────────────────────────────────────

  /**
   * Resolve the MCP standalone server JS file.
   * - Dev: the current workspace build, never the runtime-emulation cache.
   * - Prod: dist-electron/... or app.asar.unpacked/dist-electron/... under resources.
   */
  static getDevMcpStdioLaunchArgs(fallbackCommandPath: string): string[] {
    if (process.env.NODE_ENV === 'production') {
      return [this.getShortPath(fallbackCommandPath)];
    }
    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      // Supervised dev already has an immutable MCP build. Execute that exact
      // generation instead of transpiling live sources during every cold start.
      const configuredDist = process.env.AGLIT_ELECTRON_DIST_DIR?.trim();
      if (configuredDist) {
        const standaloneDir = path.resolve(
          workspaceRoot,
          'packages',
          'desktop-app',
          configuredDist,
          'desktop-app',
          'standalone'
        );
        const stagedServer = path.join(standaloneDir, 'mcp-stdio-server.js');
        const stagedBundle = path.join(standaloneDir, 'mcp-stdio-server.bundle.js');
        if (
          path.resolve(fallbackCommandPath) === stagedServer &&
          fs.existsSync(stagedServer) &&
          fs.existsSync(stagedBundle)
        ) {
          return [this.getShortPath(stagedServer)];
        }
      }
      const tsxCli = path.join(workspaceRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const mcpSource = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'api',
        'src',
        'standalone',
        'mcp-stdio-server.ts'
      );
      if (fs.existsSync(tsxCli) && fs.existsSync(mcpSource)) {
        return [
          tsxCli,
          '--tsconfig',
          path.join(workspaceRoot, 'packages', 'desktop-app', 'api', 'tsconfig.json'),
          mcpSource,
        ];
      }
    }
    const newest = this.getNewestDevMcpStandalonePath();
    return [this.getShortPath(newest || fallbackCommandPath)];
  }

  static getNewestDevMcpStandalonePath(): string | null {
    const workspaceRoot = this.findWorkspaceRoot();
    if (!workspaceRoot) {
      return null;
    }
    const generationsRoot = path.join(
      workspaceRoot,
      'packages',
      'desktop-app',
      'dist-dev-electron',
      'generations'
    );
    if (!fs.existsSync(generationsRoot)) {
      return null;
    }
    let newestPath: string | null = null;
    let newestMtime = 0;
    for (const entry of fs.readdirSync(generationsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const stub = path.join(
        generationsRoot,
        entry.name,
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      );
      const bundle = path.join(
        generationsRoot,
        entry.name,
        'desktop-app',
        'standalone',
        'mcp-stdio-server.bundle.js'
      );
      if (!fs.existsSync(stub) || !fs.existsSync(bundle)) {
        continue;
      }
      const mtime = fs.statSync(bundle).mtimeMs;
      if (mtime > newestMtime) {
        newestMtime = mtime;
        newestPath = stub;
      }
    }
    return newestPath;
  }

  static getMCPStandalonePath(): string {
    // Windows Computer Use keeps native tools in the original installation.
    // The signed JS process must launch its own matching MCP bundle.
    const selectedDist = process.env.AGLIT_ELECTRON_DIST_DIR;
    if (process.platform === 'win32' && process.env.AGLIT_PRODUCTION_RUNTIME_RELEASE === '1' &&
        selectedDist && path.isAbsolute(selectedDist) && path.basename(selectedDist) === 'dist-electron' &&
        path.basename(path.resolve(selectedDist, '../..')) === 'computer-use-runtime-releases' &&
        /^[a-f0-9]{64}$/.test(path.basename(path.dirname(selectedDist))) &&
        __filename.startsWith(selectedDist + path.sep)) {
      const directory = path.join(selectedDist, 'desktop-app', 'standalone');
      const entry = path.join(directory, 'mcp-stdio-server.js');
      if (!fs.existsSync(entry) || !fs.existsSync(path.join(directory, 'mcp-stdio-server.bundle.js')))
        throw Error('Signed Windows application MCP bundle is unavailable');
      return entry;
    }
    // Development generations receive their own immutable AGLIT_ELECTRON_DIST_DIR.
    // The supervisor's emulated runtime root can still point at its original build.
    // Resolve MCP from the selected generation, including when it is supervised.
    if (process.env.NODE_ENV !== 'production') {
      // Signed development shells can start outside the source workspace. An
      // admitted absolute generation still owns its matching MCP sidecar.
      const configuredDist = process.env.AGLIT_ELECTRON_DIST_DIR?.trim();
      if (configuredDist && path.isAbsolute(configuredDist)) {
        const standalone = path.join(configuredDist, 'desktop-app', 'standalone');
        const entry = path.join(standalone, 'mcp-stdio-server.js');
        if (fs.existsSync(entry) && fs.existsSync(path.join(standalone, 'mcp-stdio-server.bundle.js')))
          return entry;
      }
      const workspaceRoot = this.findWorkspaceRoot();
      if (workspaceRoot) {
        const desktopPackageRoot = path.join(workspaceRoot, 'packages', 'desktop-app');
        const configuredDist = process.env.AGLIT_ELECTRON_DIST_DIR?.trim();
        const distDirectories = [configuredDist, 'dist-electron', 'dist-dev-electron'].filter(
          (value, index, values): value is string =>
            Boolean(value) && values.indexOf(value) === index
        );

        for (const distDirectory of distDirectories) {
          const workspaceCandidate = path.resolve(
            desktopPackageRoot,
            distDirectory,
            'desktop-app',
            'standalone',
            'mcp-stdio-server.js'
          );
          if (fs.existsSync(workspaceCandidate)) {
            return workspaceCandidate;
          }
        }
      }
    }

    const candidate = this.getRuntimePath(
      'dist-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.js'
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }

    throw new Error(`MCP standalone server not found.\nPath checked:\n${candidate}`);
  }

  /**
   * Path relative to a staged runtime (if you ever need to refer to it inside a zip, etc.).
   * Not used for resolution; just for consistency in logs/config if you want.
   */
  static getMCPStandaloneRelativePath(): string {
    return path.join('dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js');
  }

  // ───────────────────────────────────────────────────────────────
  // Node runtime (bundled, user-installed, or override)
  // ───────────────────────────────────────────────────────────────

  static getNodeExecutablePath(): string {
    const cache = getPathCache();
    const development = require('../../../shared/computer-use-development-node.cjs');
    const developmentNode = development.readDevelopmentNodeExecutable();
    if (developmentNode) {
      // Dev's original CLI Node lives outside the packaged runtime. Its held
      // receipt/launcher/binary proof owns this cache, including invalidation.
      if (!development.isDevelopmentNodeUsabilityCurrent?.(developmentNode)) {
        if (!isUsableNodeBinary(developmentNode)) throw new Error('Original development Node runtime is unavailable');
        development.rememberDevelopmentNodeUsability?.(developmentNode);
      }
      cache.nodeExecutablePath = developmentNode;
      return developmentNode;
    }

    const cachedPath = this.getValidCachedRuntimePath(cache.nodeExecutablePath);
    if (cachedPath && isUsableNodeBinary(cachedPath)) {
      return cachedPath;
    }

    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidate = this.getRuntimePath('dist-electron', 'runtime', executableName);
    if (isUsableNodeBinary(candidate)) {
      cache.nodeExecutablePath = path.resolve(candidate);
      verboseLog(`[PathManager] Using Node runtime from ${candidate}`);
      return candidate;
    }

    throw new Error(`Bundled Node runtime not found. Path checked:\n${candidate}`);
  }

  static getFfmpegBinaryCandidates(): string[] {
    const binaryName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const candidates = new Set<string>();
    candidates.add(path.resolve(path.join(os.homedir(), '.aglit-ai', 'bin', binaryName)));
    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      candidates.add(
        path.resolve(
          path.join(
            workspaceRoot,
            'node_modules',
            '@ffmpeg-installer',
            `${process.platform}-${process.arch}`,
            binaryName
          )
        )
      );
    }
    const resourceRoot = this.getCanonicalDesktopResourceRoot();
    if (resourceRoot) {
      candidates.add(path.resolve(path.join(resourceRoot, 'bin', binaryName)));
    }
    const runtimeRoot = this.getCanonicalRuntimeRoot();
    if (runtimeRoot) {
      candidates.add(
        path.resolve(path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'bin', binaryName))
      );
    }
    return Array.from(candidates);
  }

  static getCloudflaredBinaryCandidates(): string[] {
    const names =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
    const candidates = new Set<string>();
    const resourceRoot = this.getCanonicalDesktopResourceRoot();
    const runtimeRoot = this.getCanonicalRuntimeRoot();

    for (const name of names) {
      if (process.env.NODE_ENV !== 'production') {
        const appPath = path.resolve(this.getAppInstallationPath());
        candidates.add(
          path.resolve(path.join(appPath, 'node_modules', 'cloudflared', 'bin', name))
        );
        const workspaceRoot = this.findWorkspaceRoot();
        if (workspaceRoot) {
          candidates.add(
            path.resolve(
              path.join(
                workspaceRoot,
                'packages',
                'desktop-app',
                'node_modules',
                'cloudflared',
                'bin',
                name
              )
            )
          );
        }
      }
      if (resourceRoot) {
        candidates.add(path.resolve(path.join(resourceRoot, 'bin', name)));
        candidates.add(
          path.resolve(path.join(resourceRoot, 'app', 'node_modules', 'cloudflared', 'bin', name))
        );
        candidates.add(
          path.resolve(
            path.join(resourceRoot, 'app.asar.unpacked', 'node_modules', 'cloudflared', 'bin', name)
          )
        );
      }
      if (runtimeRoot) {
        candidates.add(
          path.resolve(path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'bin', name))
        );
        candidates.add(
          path.resolve(
            path.join(
              runtimeRoot,
              'dist-electron',
              'runtime',
              'node_modules',
              'cloudflared',
              'bin',
              name
            )
          )
        );
        // Bundled app runtime dependency location.
        candidates.add(
          path.resolve(path.join(runtimeRoot, 'node_modules', 'cloudflared', 'bin', name))
        );
      }
    }
    return Array.from(candidates);
  }

  static getFfmpegBinaryPath(): string {
    const candidates = this.getFfmpegBinaryCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const pathFallbackNames = process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'];
    for (const binaryName of pathFallbackNames) {
      try {
        const { status, signal } = spawnSync(binaryName, ['-version'], {
          encoding: 'utf8',
          timeout: 5000,
          stdio: 'ignore',
          windowsHide: true,
        });
        if (status === 0 && !signal) {
          return binaryName;
        }
      } catch {
        // Try the next PATH fallback candidate.
      }
    }
    throw new Error(`FFmpeg binary not found. Paths checked:\n${candidates.join('\n')}`);
  }

  // ───────────────────────────────────────────────────────────────
  // Provider CLIs (Claude / Codex / Qwen)
  // ───────────────────────────────────────────────────────────────

  static getClaudeCliPath(): string {
    const cache = getPathCache();
    const cachedPath = this.getValidCachedRuntimePath(cache.claudeCliPath);
    if (cachedPath) {
      return cachedPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'claude',
      providerName: 'Claude',
      packageSegments: ['@anthropic-ai', 'claude-code'],
      legacyRelatives: [['cli.js'], ['bin', 'claude']],
      // Current Claude releases ship a native binary and fallback JS wrapper.
      // Older releases retain cli.js. Resolve only the sealed runtime package.
      packageRelatives: [['bin', 'claude.exe'], ['cli-wrapper.cjs'], ['cli.js']],
    });
    cache.claudeCliPath = result;
    return result;
  }

  static getCodexCliPath(): string {
    const cache = getPathCache();
    const cachedPath = this.getValidCachedRuntimePath(cache.codexCliPath);
    if (cachedPath) {
      return cachedPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'codex',
      providerName: 'Codex',
      packageSegments: ['@openai', 'codex'],
      legacyRelatives: [['bin', 'codex.js'], ['codex.js']],
      packageRelatives: [['bin', 'codex.js']],
    });
    cache.codexCliPath = result;
    return result;
  }

  static getQwenCliPath(): string {
    const cache = getPathCache();
    const cachedPath = this.getValidCachedRuntimePath(cache.qwenCliPath);
    if (cachedPath) {
      return cachedPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'qwen',
      providerName: 'Qwen',
      packageSegments: ['@qwen-code', 'qwen-code'],
      legacyRelatives: [['cli.js'], ['bin', 'qwen'], ['index.js'], ['dist', 'cli.js']],
      packageRelatives: [['cli.js']],
    });
    cache.qwenCliPath = result;
    return result;
  }

  static getGrokCliPath(): string {
    const cache = getPathCache();
    const cachedPath = this.getValidCachedRuntimePath(cache.grokCliPath);
    if (cachedPath) {
      return cachedPath;
    }

    const binaryName = process.platform === 'win32' ? 'grok.exe' : 'grok';
    const candidates: string[] = [];
    const envPath = process.env.AGLIT_GROK_CLI_PATH?.trim();
    if (envPath) {
      candidates.push(envPath);
    }
    candidates.push(path.join(this.getGrokHomeDir(), 'bin', binaryName));
    candidates.push(path.join(os.homedir(), '.grok', 'bin', binaryName));
    try {
      const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [binaryName], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (which.status === 0 && typeof which.stdout === 'string') {
        const first = which.stdout
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(Boolean);
        if (first) {
          candidates.push(first);
        }
      }
    } catch {
      // PATH lookup is best-effort; fall through to well-known locations.
    }
    candidates.push(path.join('/usr/local/bin', binaryName));
    candidates.push(path.join('/opt/homebrew/bin', binaryName));

    for (const candidatePath of candidates) {
      if (candidatePath && fs.existsSync(candidatePath)) {
        cache.grokCliPath = path.resolve(candidatePath);
        return cache.grokCliPath;
      }
    }

    throw new Error(
      `Grok CLI executable not found.\nPaths checked:\n${candidates.join('\n')}\nInstall Grok Build (https://x.ai/cli) or set AGLIT_GROK_CLI_PATH.`
    );
  }

  static getCopilotCliPath(): string {
    const cache = getPathCache();
    const cachedPath = this.getValidCachedRuntimePath(cache.copilotCliPath);
    if (cachedPath) {
      return cachedPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'copilot',
      providerName: 'GitHub Copilot',
      packageSegments: ['@github', 'copilot'],
      legacyRelatives: [['npm-loader.js'], ['bin', 'copilot']],
      packageRelatives: [['npm-loader.js']],
    });
    cache.copilotCliPath = result;
    return result;
  }

  private static resolveProviderCliPath(config: ProviderCliConfig): string {
    // Always resolve provider CLIs from the canonical runtime root.
    const packageRelatives = config.packageRelatives ?? config.legacyRelatives;
    let bundledCandidates: string[] = [];
    try {
      bundledCandidates = packageRelatives.map(relative =>
        this.getRuntimePath('node_modules', ...config.packageSegments, ...relative)
      );
    } catch {
      throw new Error(
        `${config.providerName} CLI executable not found.\nRuntime root could not be resolved.`
      );
    }

    for (const candidatePath of bundledCandidates) {
      // Provider CLIs are executed by an external Node process, which cannot
      // reliably execute entrypoints inside app.asar paths.
      if (
        candidatePath.includes(`${path.sep}app.asar${path.sep}`) &&
        !candidatePath.includes(`${path.sep}app.asar.unpacked${path.sep}`)
      ) {
        continue;
      }
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    const installationHint =
      config.installationHint ??
      'Re-run the desktop app installer to restore bundled provider CLIs.';

    throw new Error(
      `${config.providerName} CLI executable not found.\n` +
        `Paths checked:\n${bundledCandidates.join('\n')}\n${installationHint}`
    );
  }

  private static invalidateRuntimeExecutableCacheIfRootChanged(runtimeRoot: string): void {
    const cache = getPathCache();
    const normalizedRoot = path.resolve(runtimeRoot);
    if (cache.runtimeRootPath === normalizedRoot) {
      return;
    }

    cache.runtimeRootPath = normalizedRoot;
    cache.nodeExecutablePath = null;
    cache.claudeCliPath = null;
    cache.codexCliPath = null;
    cache.qwenCliPath = null;
    cache.grokCliPath = null;
    cache.copilotCliPath = null;
  }

  private static getValidCachedRuntimePath(cachedPath: string | null): string | null {
    if (!cachedPath) {
      return null;
    }

    if (!fs.existsSync(cachedPath)) {
      return null;
    }

    const runtimeRoot = this.getCanonicalRuntimeRootOrThrow();
    const normalizedRoot = path.resolve(runtimeRoot);
    const normalizedPath = path.resolve(cachedPath);
    if (
      normalizedPath !== normalizedRoot &&
      !normalizedPath.startsWith(`${normalizedRoot}${path.sep}`)
    ) {
      return null;
    }

    if (
      normalizedPath.includes(`${path.sep}app.asar${path.sep}`) &&
      !normalizedPath.includes(`${path.sep}app.asar.unpacked${path.sep}`)
    ) {
      return null;
    }

    return normalizedPath;
  }

  // ───────────────────────────────────────────────────────────────
  // Misc helpers (env, CLI helper script)
  // ───────────────────────────────────────────────────────────────

  /**
   * Base env used when spawning providers / MCP server.
   * Currently just sets AGLIT_AI_PATH and optional log dir.
   */
  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    const env: Record<string, string> = {
      AGLIT_AI_PATH: appPath,
    };
    const runtimeRoot = this.getCanonicalRuntimeRoot();
    if (runtimeRoot) {
      env.AGLIT_RUNTIME_ROOT = runtimeRoot;
    }
    const logDir = this.getDesktopLogDirectory();
    if (logDir) {
      env.AGLIT_DESKTOP_LOG_DIR = logDir;
    }
    return env;
  }

  static getScreenCaptureHelperPath(): string {
    const override = process.env.AGLIT_SCK_HELPER_PATH;
    if (override && override.trim().length > 0) {
      return override;
    }

    if (this.isDevMode()) {
      const candidates = this.getScreenCaptureHelperCandidates();
      return candidates.find(candidate => fs.existsSync(candidate)) ?? candidates[0];
    }

    // Application updates replace code, while native helpers stay in the
    // original signed Desktop resources.
    const resources = process.platform === 'darwin' ? this.getCanonicalDesktopResourceRoot() : undefined;
    const runtimeRoot = process.platform === 'darwin'
      ? resources && this.resolveRuntimeRootCandidate(resources)
      : this.getCanonicalRuntimeRootOrThrow();
    if (!runtimeRoot) throw new Error('Original native Desktop resources are unavailable.');

    const bundledAppPath = path.join(
      runtimeRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'screen-capture-helper.app',
      'Contents',
      'MacOS',
      'screen-capture-helper'
    );
    if (fs.existsSync(bundledAppPath)) {
      return bundledAppPath;
    }
    if (process.platform === 'darwin') {
      throw new Error('Original native Screen Control helper is unavailable.');
    }

    return path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'bin', 'screen-capture-helper');
  }

  static getScreenCaptureHelperCandidates(): string[] {
    const candidates: string[] = [];
    const addCandidate = (candidate: string | null | undefined) => {
      if (!candidate) {
        return;
      }
      const trimmed = candidate.trim();
      // Screen Control's sealed app bundle is the permission owner. A loose
      // SwiftPM executable cannot substitute for its environment identity.
      if (process.platform === 'darwin' && !/\.app\/Contents\/MacOS\/screen-capture-helper$/.test(trimmed)) {
        return;
      }
      if (!trimmed || candidates.includes(trimmed)) {
        return;
      }
      candidates.push(trimmed);
    };
    const override = process.env.AGLIT_SCK_HELPER_PATH;
    if (override && override.trim().length > 0) {
      addCandidate(override);
    }

    const workspaceRoot = this.findWorkspaceRoot();
    const addWorkspaceCandidates = () => {
      if (!workspaceRoot) {
        return;
      }
      const distPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'bin',
        'screen-capture-helper'
      );
      const distAppPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'bin',
        'screen-capture-helper.app',
        'Contents',
        'MacOS',
        'screen-capture-helper'
      );
      const debugPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'screen-capture-helper',
        '.build',
        'debug',
        'screen-capture-helper'
      );
      const devElectronPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-dev-electron',
        'desktop-app',
        'bin',
        'screen-capture-helper'
      );
      const devElectronAppPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-dev-electron',
        'desktop-app',
        'bin',
        'screen-capture-helper.app',
        'Contents',
        'MacOS',
        'screen-capture-helper'
      );

      if (process.env.AGLIT_SCK_HELPER_PREFER_DEV_BUILD === '1') {
        addCandidate(debugPath);
        addCandidate(devElectronAppPath);
        addCandidate(devElectronPath);
        addCandidate(distAppPath);
        addCandidate(distPath);
      } else {
        addCandidate(devElectronAppPath);
        addCandidate(devElectronPath);
        addCandidate(distAppPath);
        addCandidate(distPath);
        addCandidate(debugPath);
      }
    };

    if (this.isDevMode()) {
      if (!workspaceRoot) {
        // Host-enrolled source runs keep the original signed native helpers in
        // their canonical installed runtime; source snapshots need no monorepo.
        const runtimeRoot = this.getCanonicalRuntimeRoot();
        if (runtimeRoot) {
          addCandidate(path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'bin',
            'screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper'));
          addCandidate(path.join(runtimeRoot, 'dist-electron', 'desktop-app', 'bin',
            'screen-capture-helper'));
        }
        if (!candidates.some(candidate => fs.existsSync(candidate))) {
          throw new Error('Cannot find workspace root or retained runtime screen-capture-helper');
        }
        return candidates;
      }
      addWorkspaceCandidates();
      return candidates;
    }

    const bundledAppPath = this.getRuntimePath(
      'dist-electron',
      'desktop-app',
      'bin',
      'screen-capture-helper.app',
      'Contents',
      'MacOS',
      'screen-capture-helper'
    );
    addCandidate(bundledAppPath);

    if (process.platform === 'darwin') {
      addCandidate(
        path.join(
          '/Applications',
          'Aglit AI.app',
          'Contents',
          'Resources',
          'app',
          'dist-electron',
          'desktop-app',
          'bin',
          'screen-capture-helper.app',
          'Contents',
          'MacOS',
          'screen-capture-helper'
        )
      );
    }

    addCandidate(this.getScreenCaptureHelperPath());
    addWorkspaceCandidates();
    return candidates;
  }

  static getCameraCaptureHelperPath(): string {
    const platform = process.platform;
    if (this.isDevMode()) {
      // Dev: use locally built helper from native source
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev camera-capture-helper');
      }
      if (platform === 'win32') {
        const distPath = path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'dist-electron',
          'desktop-app',
          'bin',
          'WindowsCameraCaptureHelper.exe'
        );
        if (fs.existsSync(distPath)) {
          return distPath;
        }
        return path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-camera-capture-helper',
          'bin',
          'Debug',
          'net8.0',
          'WindowsCameraCaptureHelper.exe'
        );
      }

      const distPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'bin',
        'camera-capture-helper'
      );
      if (fs.existsSync(distPath)) {
        return distPath;
      }
      return path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'camera-capture-helper',
        '.build',
        'debug',
        'camera-capture-helper'
      );
    }

    if (platform === 'win32') {
      return this.getRuntimePath(
        'dist-electron',
        'desktop-app',
        'bin',
        'WindowsCameraCaptureHelper.exe'
      );
    }
    return this.getRuntimePath('dist-electron', 'desktop-app', 'bin', 'camera-capture-helper');
  }

  static getCameraCaptureHelperCandidates(): string[] {
    if (this.isDevMode() && process.platform === 'win32') {
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev camera-capture-helper');
      }
      return [
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'dist-electron',
          'desktop-app',
          'bin',
          'WindowsCameraCaptureHelper.exe'
        ),
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-camera-capture-helper',
          'bin',
          'Debug',
          'net8.0',
          'WindowsCameraCaptureHelper.exe'
        ),
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-camera-capture-helper',
          'bin',
          'Release',
          'net8.0',
          'WindowsCameraCaptureHelper.exe'
        ),
      ];
    }

    return [this.getCameraCaptureHelperPath()];
  }

  static getWindowsInputHelperCandidates(): string[] {
    const candidates: string[] = [];
    const addCandidate = (candidate: string | null | undefined) => {
      if (!candidate) {
        return;
      }
      const trimmed = candidate.trim();
      if (!trimmed || candidates.includes(trimmed)) {
        return;
      }
      candidates.push(trimmed);
    };

    const override = process.env.AGLIT_WINDOWS_INPUT_HELPER_PATH;
    if (override && override.trim().length > 0) {
      addCandidate(override);
    }

    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      addCandidate(
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'dist-electron',
          'desktop-app',
          'native',
          'WindowsInputHelper.exe'
        )
      );
      addCandidate(
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-input-helper',
          'bin',
          'Release',
          'net8.0',
          'win-x64',
          'publish',
          'WindowsInputHelper.exe'
        )
      );
      addCandidate(
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-input-helper',
          'bin',
          'Debug',
          'net8.0',
          'win-x64',
          'publish',
          'WindowsInputHelper.exe'
        )
      );
    }

    addCandidate(
      this.getRuntimePath('dist-electron', 'desktop-app', 'native', 'WindowsInputHelper.exe')
    );
    addCandidate(path.join(this.getAppInstallationPath(), 'native', 'WindowsInputHelper.exe'));
    return candidates;
  }

  static getSdkIpcHelperPath(): string {
    if (process.platform !== 'darwin') {
      throw new Error('sdk-xpc-client is only available on macOS');
    }

    if (this.isDevMode()) {
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev sdk-xpc-client');
      }
      const basePath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'sdk-xpc-client',
        '.build'
      );
      const debugPath = path.join(basePath, 'debug', 'sdk-xpc-client');
      if (fs.existsSync(debugPath)) {
        return debugPath;
      }
      const releasePath = path.join(basePath, 'release', 'sdk-xpc-client');
      if (fs.existsSync(releasePath)) {
        return releasePath;
      }
      return debugPath;
    }

    return this.getRuntimePath('dist-electron', 'desktop-app', 'bin', 'sdk-xpc-client');
  }

  static getSdkIpcHelperCandidates(): string[] {
    return [this.getSdkIpcHelperPath()];
  }

  static getSdkXpcBrokerPath(): string {
    if (this.isDevMode()) {
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev aglit-sdk-extension');
      }
      const basePath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'sdk-xpc-broker',
        '.build'
      );
      const debugPath = path.join(basePath, 'debug', 'aglit-sdk-extension');
      if (fs.existsSync(debugPath)) {
        return debugPath;
      }
      const releasePath = path.join(basePath, 'release', 'aglit-sdk-extension');
      if (fs.existsSync(releasePath)) {
        return releasePath;
      }
      return debugPath;
    }

    return this.getRuntimePath('dist-electron', 'desktop-app', 'bin', 'aglit-sdk-extension');
  }

  static getSdkXpcBrokerCandidates(): string[] {
    return [this.getSdkXpcBrokerPath()];
  }

  /**
   * On Windows, convert a path to its 8.3 short format to avoid issues with spaces.
   * This is important when the path will be used by external tools (like provider CLIs)
   * that may not properly handle paths with spaces.
   * Returns the original path on non-Windows platforms or if conversion fails.
   */
  static getShortPath(longPath: string): string {
    return getWindowsShortPath(longPath);
  }

  /**
   * Get the Node executable path in short format (8.3) for Windows.
   * This is useful when passing the path to external tools that may not
   * handle paths with spaces correctly.
   */
  static getNodeExecutablePathShort(): string {
    const nodePath = this.getNodeExecutablePath();
    return getWindowsShortPath(nodePath);
  }
}
