import { spawnSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execPath } from 'process';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

// Global cache for expensive path lookups (survives HMR)
interface PathManagerCache {
  nodeExecutablePath: string | null;
  appInstallationPath: string | null;
  claudeCliPath: string | null;
  codexCliPath: string | null;
  geminiCliPath: string | null;
  qwenCliPath: string | null;
  initialized: boolean;
}
const PATH_CACHE_KEY = '__pathManagerCache__';
function getPathCache(): PathManagerCache {
  if (!(globalThis as any)[PATH_CACHE_KEY]) {
    (globalThis as any)[PATH_CACHE_KEY] = {
      nodeExecutablePath: null,
      appInstallationPath: null,
      claudeCliPath: null,
      codexCliPath: null,
      geminiCliPath: null,
      qwenCliPath: null,
      initialized: false,
    };
  }
  return (globalThis as any)[PATH_CACHE_KEY];
}

function isUsableNodeBinary(candidatePath: string): boolean {
  try {
    const stats = fs.statSync(candidatePath);
    if (!stats.isFile()) {
      return false;
    }

    const { status, signal } = spawnSync(candidatePath, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: 'ignore',
    });

    return status === 0 && !signal;
  } catch {
    return false;
  }
}

/**
 * On Windows, convert a path to its 8.3 short format to avoid issues with spaces.
 * This is important when the path will be used by external tools (like Gemini CLI)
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
    if (shortPath && fs.existsSync(shortPath)) {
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

function resolveCommandPath(command: string): string | null {
  try {
    const resolver = process.platform === 'win32' ? 'where' : 'which';
    const { status, stdout } = spawnSync(resolver, [command], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (status !== 0) {
      return null;
    }
    const line = stdout.split('\n')[0]?.trim();
    return line || null;
  } catch {
    return null;
  }
}

function resolveUserBinaryPath(command: string): string | null {
  const home = os.homedir();
  const directCandidates = [
    path.join(home, 'bin', command),
    path.join(home, '.local', 'bin', command),
    path.join(home, '.volta', 'bin', command),
    path.join(home, '.asdf', 'shims', command),
  ];

  for (const candidate of directCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const nvmRoot = process.env.NVM_DIR || path.join(home, '.nvm');
  const nvmVersionsDir = path.join(nvmRoot, 'versions', 'node');
  if (fs.existsSync(nvmVersionsDir)) {
    try {
      const versionDirs = fs
        .readdirSync(nvmVersionsDir)
        .filter(entry => entry.startsWith('v'))
        .sort()
        .reverse();
      for (const versionDir of versionDirs) {
        const candidate = path.join(nvmVersionsDir, versionDir, 'bin', command);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      // Ignore and fall through.
    }
  }

  return null;
}

type ProviderCliConfig = {
  providerId: string;
  providerName: string;
  packageSegments: string[];
  legacyRelatives: string[][];
  packageRelatives?: string[][];
  binaryNames?: string[];
  installationHint?: string;
};

export class PathManager {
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

    // macOS .app bundle
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = `${execPath.split('.app/Contents/')[0]}.app`;
      const resourcesPath = path.join(appBundlePath, 'Contents', 'Resources');
      return resourcesPath;
    }

    // Packaged Windows/Linux builds expose resourcesPath; prefer it when available.
    if (process.resourcesPath && fs.existsSync(process.resourcesPath)) {
      return process.resourcesPath;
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
      const appName = this.isDevMode() ? 'Aglit AI (Dev)' : 'Aglit AI';
      if (process.platform === 'darwin') {
        basePath = path.join(os.homedir(), 'Library', 'Application Support', appName);
      } else if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
        basePath = path.join(appData, appName);
      } else {
        basePath = path.join(os.homedir(), '.config', appName);
      }
    }

    try {
      if (!fs.existsSync(basePath)) {
        fs.mkdirSync(basePath, { recursive: true });
        if (process.env.AGLIT_SUPPRESS_STDIO_LOGS !== '1') {
          console.log(`🗄️ [PathManager] Created user data directory: ${basePath}`);
        }
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure user data directory ${basePath}:`, error);
    }

    return basePath;
  }

  /**
   * Get the Gemini CLI config directory used by the app.
   * On macOS, keep legacy ~/.gemini for compatibility with existing Gemini logins.
   * On other platforms, use userData to avoid cross-app account leakage.
   */
  static getGeminiConfigDir(): string {
    const configDir =
      process.platform === 'darwin'
        ? path.join(os.homedir(), '.gemini')
        : path.join(this.getUserDataPath(), 'gemini');
    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure Gemini config dir ${configDir}:`, error);
    }
    return configDir;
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
    // Use userData in dev to avoid cross-OS sync collisions on python-venvs.
    const basePath = this.getUserDataPath();
    const platformPath = path.join(basePath, 'python-venvs', process.platform);
    if (fs.existsSync(platformPath)) {
      return platformPath;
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

    return platformPath;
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
    if (process.resourcesPath) {
      candidates.add(path.resolve(process.resourcesPath));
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
    const candidates = this.getBundledResourceCandidates([['resources', ...segments]]);

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(`Desktop resources not found.\n` + `Paths checked:\n${candidates.join('\n')}`);
  }

  // ───────────────────────────────────────────────────────────────
  // MCP standalone server (no ~/.aglit-ai copy)
  // ───────────────────────────────────────────────────────────────

  /**
   * Resolve the MCP standalone server JS file.
   * - Dev: dist-electron/desktop-app/standalone/mcp-stdio-server.js in workspace.
   * - Prod: dist-electron/... or app.asar.unpacked/dist-electron/... under resources.
   */
  static getMCPStandalonePath(): string {
    // Dev: look relative to workspace root
    if (!process.resourcesPath && this.isDevMode()) {
      const workspaceRoot = this.findWorkspaceRoot() ?? process.cwd();
      const devCandidate = path.join(
        workspaceRoot,
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      );
      if (fs.existsSync(devCandidate)) {
        return path.resolve(devCandidate);
      }
    }

    const roots = this.getInstallationSearchRoots();
    const relatives = [
      ['dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'],
      ['app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'],
    ];

    const tried: string[] = [];

    for (const root of roots) {
      for (const rel of relatives) {
        const candidate = path.join(root, ...rel);
        tried.push(candidate);
        if (fs.existsSync(candidate)) {
          return path.resolve(candidate);
        }
      }
    }

    throw new Error(`MCP standalone server not found.\nPaths checked:\n${tried.join('\n')}`);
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
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const override = process.env.AGLIT_NODE_RUNTIME_PATH;
    const candidates: string[] = [];
    const isProduction = process.env.NODE_ENV === 'production';

    if (override) {
      candidates.push(path.resolve(override));
    }

    // Bundled Node under resources (dist-electron/runtime or runtime)
    candidates.push(
      ...this.getBundledResourceCandidates([
        ['dist-electron', 'runtime', executableName],
        ['runtime', executableName],
      ])
    );

    // User-installed Node runtime at user data path/runtime/node
    // This handles macOS app translocation and cases where the bundled runtime
    // isn't accessible from the current app location
    const userRuntimePath = path.join(this.getUserDataPath(), 'runtime', executableName);
    candidates.push(userRuntimePath);

    if (!isProduction) {
      // System PATH fallback – essential for dev mode on Windows where there is
      // no bundled runtime directory.
      const systemNode = resolveCommandPath(executableName);
      if (systemNode) {
        candidates.push(systemNode);
      }

      // As a last resort in dev, fall back to execPath.
      candidates.push(execPath);
    }

    for (const candidate of candidates) {
      if (isUsableNodeBinary(candidate)) {
        verboseLog(`[PathManager] Using Node runtime from ${candidate}`);
        return candidate;
      }
    }

    throw new Error(`Bundled Node runtime not found. Paths checked:\n${candidates.join('\n')}`);
  }

  // ───────────────────────────────────────────────────────────────
  // Provider CLIs (Gemini / Claude / Codex / Qwen)
  // ───────────────────────────────────────────────────────────────

  static getClaudeCliPath(): string {
    const cache = getPathCache();
    if (cache.claudeCliPath) {
      return cache.claudeCliPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'claude',
      providerName: 'Claude',
      packageSegments: ['@anthropic-ai', 'claude-code'],
      legacyRelatives: [['cli.js'], ['bin', 'claude']],
      packageRelatives: [['cli.js']],
      binaryNames: ['claude'],
    });
    cache.claudeCliPath = result;
    return result;
  }

  static getCodexCliPath(): string {
    const cache = getPathCache();
    if (cache.codexCliPath) {
      return cache.codexCliPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'codex',
      providerName: 'Codex',
      packageSegments: ['@openai', 'codex'],
      legacyRelatives: [['bin', 'codex.js'], ['codex.js']],
      packageRelatives: [['bin', 'codex.js']],
      binaryNames: ['codex'],
    });
    cache.codexCliPath = result;
    return result;
  }

  static getGeminiCliPath(): string {
    const cache = getPathCache();
    if (cache.geminiCliPath) {
      return cache.geminiCliPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'gemini',
      providerName: 'Gemini',
      packageSegments: ['@google', 'gemini-cli'],
      legacyRelatives: [
        ['cli.js'],
        ['bin', 'gemini'],
        ['dist', 'index.js'],
        ['dist', 'cli.js'],
        ['index.js'],
      ],
      packageRelatives: [
        ['dist', 'index.js'],
        ['dist', 'cli.js'],
      ],
      binaryNames: ['gemini'],
    });
    cache.geminiCliPath = result;
    return result;
  }

  static getQwenCliPath(): string {
    const cache = getPathCache();
    if (cache.qwenCliPath) {
      return cache.qwenCliPath;
    }
    const result = this.resolveProviderCliPath({
      providerId: 'qwen',
      providerName: 'Qwen',
      packageSegments: ['@qwen-code', 'qwen-code'],
      legacyRelatives: [['cli.js'], ['bin', 'qwen'], ['index.js'], ['dist', 'cli.js']],
      packageRelatives: [['cli.js']],
      binaryNames: ['qwen'],
    });
    cache.qwenCliPath = result;
    return result;
  }

  private static resolveProviderCliPath(config: ProviderCliConfig): string {
    // We no longer use ~/.aglit-ai/provider-modules; only bundled node_modules.
    const envOverrideKey = `AGLIT_${config.providerId.toUpperCase()}_CLI_PATH`;
    const envOverride = process.env[envOverrideKey];
    if (envOverride && envOverride.trim()) {
      const resolved = path.resolve(envOverride.trim());
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    }

    // Always prefer bundled CLIs first so packaged app behavior is deterministic
    // and does not depend on user-installed/Homebrew binaries.
    const packageRelatives = config.packageRelatives ?? config.legacyRelatives;
    const bundledCandidates = this.getBundledResourceCandidates(
      packageRelatives.map(relative => ['node_modules', ...config.packageSegments, ...relative])
    );

    for (const candidatePath of bundledCandidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    // Fallback to PATH/user binaries only when bundled CLI is missing.
    if (config.binaryNames?.length) {
      for (const binary of config.binaryNames) {
        const resolved = resolveCommandPath(binary);
        if (resolved && fs.existsSync(resolved)) {
          return resolved;
        }
      }
      for (const binary of config.binaryNames) {
        const resolved = resolveUserBinaryPath(binary);
        if (resolved && fs.existsSync(resolved)) {
          return resolved;
        }
      }
    }

    const installationHint =
      config.installationHint ??
      'Re-run the desktop app installer or run `pnpm install` from the workspace to restore provider CLIs.';

    throw new Error(
      `${config.providerName} CLI executable not found.\n` +
        `Paths checked:\n${bundledCandidates.join('\n')}\n${installationHint}`
    );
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
      // Dev: use locally built helper from native source
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev screen-capture-helper');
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
      if (process.env.AGLIT_SCK_HELPER_PREFER_DEV_BUILD === '1') {
        return debugPath;
      }
      if (fs.existsSync(distPath)) {
        return distPath;
      }
      return debugPath;
    }

    // Prod: use bundled helper from app resources
    if (!process.resourcesPath) {
      throw new Error('process.resourcesPath not available for prod screen-capture-helper');
    }
    return path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'screen-capture-helper'
    );
  }

  static getScreenCaptureHelperCandidates(): string[] {
    const candidates: string[] = [];
    const override = process.env.AGLIT_SCK_HELPER_PATH;
    if (override && override.trim().length > 0) {
      candidates.push(override);
    }

    if (this.isDevMode()) {
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev screen-capture-helper');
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

      if (process.env.AGLIT_SCK_HELPER_PREFER_DEV_BUILD === '1') {
        candidates.push(debugPath, distPath);
      } else {
        candidates.push(distPath, debugPath);
      }
      return candidates;
    }

    return [this.getScreenCaptureHelperPath()];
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

    // Prod: use bundled helper from app resources
    if (!process.resourcesPath) {
      throw new Error('process.resourcesPath not available for prod camera-capture-helper');
    }
    if (platform === 'win32') {
      return path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'bin',
        'WindowsCameraCaptureHelper.exe'
      );
    }
    return path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'camera-capture-helper'
    );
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

  static getHomeAssistantHelperPath(): string {
    if (this.isDevMode()) {
      const workspaceRoot = this.findWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error('Cannot find workspace root for dev home-assistant-helper');
      }
      const appPath = path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'bin',
        'AglitHomeAssistantHelper.app',
        'Contents',
        'MacOS',
        'aglit-ai-home-assistant'
      );
      if (fs.existsSync(appPath)) {
        return appPath;
      }
      return path.join(
        workspaceRoot,
        'packages',
        'desktop-app',
        'native',
        'home-assistant-helper',
        '.build',
        'debug',
        'aglit-ai-home-assistant'
      );
    }

    if (!process.resourcesPath) {
      throw new Error('process.resourcesPath not available for prod home-assistant-helper');
    }
    const appPath = path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'AglitHomeAssistantHelper.app',
      'Contents',
      'MacOS',
      'aglit-ai-home-assistant'
    );
    if (fs.existsSync(appPath)) {
      return appPath;
    }
    return path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'aglit-ai-home-assistant'
    );
  }

  static getHomeAssistantHelperCandidates(): string[] {
    return [this.getHomeAssistantHelperPath()];
  }

  static getSdkIpcHelperPath(): string {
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

    if (!process.resourcesPath) {
      throw new Error('process.resourcesPath not available for prod sdk-xpc-client');
    }
    return path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'sdk-xpc-client'
    );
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

    if (!process.resourcesPath) {
      throw new Error('process.resourcesPath not available for prod aglit-sdk-extension');
    }
    return path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'dist-electron',
      'desktop-app',
      'bin',
      'aglit-sdk-extension'
    );
  }

  static getSdkXpcBrokerCandidates(): string[] {
    return [this.getSdkXpcBrokerPath()];
  }

  /**
   * On Windows, convert a path to its 8.3 short format to avoid issues with spaces.
   * This is important when the path will be used by external tools (like Gemini CLI)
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
