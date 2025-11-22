import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execPath } from 'process';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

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

export class PathManager {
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

  static getAppInstallationPath(): string {
    const overridePath = process.env.AGLIT_AI_PATH;
    if (overridePath) {
      const resolvedOverride = path.resolve(overridePath);

      const overrideExists = fs.existsSync(resolvedOverride);
      const hasStandaloneServer =
        overrideExists &&
        (fs.existsSync(
          path.join(
            resolvedOverride,
            'packages',
            'api',
            'dist',
            'standalone',
            'mcp-stdio-server.js'
          )
        ) ||
          fs.existsSync(
            path.join(
              resolvedOverride,
              'node_modules',
              '@aglit-ai',
              'api',
              'dist',
              'standalone',
              'mcp-stdio-server.js'
            )
          ) ||
          fs.existsSync(
            path.join(
              resolvedOverride,
              'app.asar',
              'node_modules',
              '@aglit-ai',
              'api',
              'dist',
              'standalone',
              'mcp-stdio-server.js'
            )
          ));

      if (overrideExists && hasStandaloneServer) {
        return resolvedOverride;
      }
    }

    if (process.env.NODE_ENV === 'development') {
      const workspaceRoot = this.findWorkspaceRoot();
      if (workspaceRoot) {
        return workspaceRoot;
      }
      return process.cwd();
    }

    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = `${execPath.split('.app/Contents/')[0]}.app`;
      const resourcesPath = path.join(appBundlePath, 'Contents/Resources');
      return resourcesPath;
    }

    return process.cwd();
  }

  static getUserDataPath(): string {
    const override = process.env.AGLIT_USER_DATA_PATH;
    const homeDir = override ? '' : os.homedir();
    const basePath = override ? override : path.join(homeDir, '.aglit-ai');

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

  static getDesktopResourcesPath(...segments: string[]): string {
    const candidates = this.getBundledResourceCandidates([['resources', ...segments]]);

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(`Desktop resources not found.\n` + `Paths checked:\n${candidates.join('\n')}`);
  }

  static getMCPStandalonePath(): string {
    const candidates: string[] = [];
    const pushCandidate = (value: string | null | undefined) => {
      if (!value) {
        return;
      }
      const normalized = path.resolve(value);
      if (!candidates.includes(normalized)) {
        candidates.push(normalized);
      }
    };
    const appInstallationPath = this.getAppInstallationPath();
    if (appInstallationPath) {
      pushCandidate(
        path.join(
          appInstallationPath,
          'dist-electron',
          'desktop-app',
          'standalone',
          'mcp-stdio-server.js'
        )
      );
      pushCandidate(
        path.join(
          appInstallationPath,
          'app.asar.unpacked',
          'dist-electron',
          'desktop-app',
          'standalone',
          'mcp-stdio-server.js'
        )
      );
    }

    const bundledCandidates = this.getBundledResourceCandidates([
      ['dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'],
    ]);
    bundledCandidates.forEach(candidate => pushCandidate(candidate));

    pushCandidate(
      path.join(
        this.getUserDataPath(),
        'runtime',
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      )
    );

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `MCP standalone server not found.\n` + `Paths checked:\n${candidates.join('\n')}`
    );
  }

  static getMCPStandaloneRelativePath(): string {
    // Reference relative to the staged runtime so logs/configs look the same in dev and prod
    return path.join('dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js');
  }

  static getNodeExecutablePath(): string {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidates = this.getBundledResourceCandidates([
      ['dist-electron', 'runtime', executableName],
    ]);

    for (const candidatePath of candidates) {
      verboseLog(`[PathManager] Checking for bundled Node at: ${candidatePath}`);
      if (fs.existsSync(candidatePath)) {
        verboseLog(`[PathManager] Bundled Node exists, verifying it's usable...`);
        if (isUsableNodeBinary(candidatePath)) {
          verboseLog(`[PathManager] ✅ Using bundled Node runtime: ${candidatePath}`);
          return path.resolve(candidatePath);
        } else {
          console.warn(`⚠️ [PathManager] Bundled Node exists but is not usable: ${candidatePath}`);
        }
      }
    }

    const systemNode = process.execPath;
    verboseLog(`[PathManager] Falling back to system Node: ${systemNode}`);

    if (isUsableNodeBinary(systemNode)) {
      verboseLog(`[PathManager] ✅ Using system Node runtime: ${systemNode}`);
      return systemNode;
    }

    console.error(
      `❌ [PathManager] FATAL: Neither bundled nor system Node is usable! ` +
        `Checked paths:\n${candidates.join('\n')}\nSystem: ${systemNode}`
    );

    return systemNode;
  }

  static getClaudeCliPath(): string {
    const userDataPath = this.getUserDataPath();
    const candidatePaths = [
      path.join(userDataPath, 'provider-modules', 'claude', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'claude', 'bin', 'claude'),
    ];

    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Claude CLI executable not found under ~/.aglit-ai/provider-modules.\n` +
        `Expected files:\n${candidatePaths.join('\n')}\nRun the desktop app to reinstall provider modules.`
    );
  }

  static getCodexCliPath(): string {
    const userDataPath = this.getUserDataPath();
    const candidatePaths = [
      path.join(userDataPath, 'provider-modules', 'codex', 'bin', 'codex.js'),
      path.join(userDataPath, 'provider-modules', 'codex', 'codex.js'),
    ];

    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Codex CLI executable not found under ~/.aglit-ai/provider-modules.\n` +
        `Expected files:\n${candidatePaths.join('\n')}\nRun the desktop app to reinstall provider modules.`
    );
  }

  static getGeminiCliPath(): string {
    const userDataPath = this.getUserDataPath();
    const candidatePaths = [
      path.join(userDataPath, 'provider-modules', 'gemini', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'gemini', 'bin', 'gemini'),
      path.join(userDataPath, 'provider-modules', 'gemini', 'dist', 'index.js'),
      path.join(userDataPath, 'provider-modules', 'gemini', 'dist', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'gemini', 'index.js'),
    ];

    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Gemini CLI executable not found under ~/.aglit-ai/provider-modules.\n` +
        `Expected files:\n${candidatePaths.join('\n')}\nRun the desktop app to reinstall provider modules.`
    );
  }

  static getQwenCliPath(): string {
    const userDataPath = this.getUserDataPath();
    const candidatePaths = [
      path.join(userDataPath, 'provider-modules', 'qwen', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'bin', 'qwen'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'index.js'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'dist', 'cli.js'),
    ];

    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Qwen CLI executable not found under ~/.aglit-ai/provider-modules.\n` +
        `Expected files:\n${candidatePaths.join('\n')}\nRun the desktop app to reinstall provider modules.`
    );
  }

  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    return {
      AGLIT_AI_PATH: appPath,
    };
  }

  static getRemoteTunnelProxyPath(): string {
    const candidates = this.getBundledResourceCandidates([
      ['dist-electron', 'runtime', 'remote-tunnel-proxy.js'],
    ]);

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Remote tunnel proxy helper not found.\n` + `Paths checked:\n${candidates.join('\n')}`
    );
  }

  static getRemoteAccessGatewayPath(): string {
    const candidates = this.getBundledResourceCandidates([
      ['dist-electron', 'runtime', 'remote-access-gateway.js'],
    ]);

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Remote access gateway helper not found.\n` + `Paths checked:\n${candidates.join('\n')}`
    );
  }

  private static getInstallationSearchRoots(): string[] {
    const candidates = new Set<string>();
    const installPath = this.getAppInstallationPath();
    if (installPath) {
      candidates.add(path.resolve(installPath));
    }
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
      pushCandidate(path.join(base, 'app.asar'));
      pushCandidate(path.join(base, 'app.asar.unpacked'));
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
      return relative.split(/[\\/]+/).filter(segment => segment.length > 0);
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
}
