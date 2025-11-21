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
    const baseCandidates = [
      path.join(this.getAppInstallationPath(), 'packages', 'desktop-app', 'resources'),
      path.join(this.getAppInstallationPath(), 'resources'),
    ];

    let base = baseCandidates.find(candidate => fs.existsSync(candidate));
    if (!base) {
      base = baseCandidates[0];
    }

    return segments && segments.length > 0 ? path.join(base, ...segments) : base;
  }

  private static appendProviderModuleCandidates(
    candidates: string[],
    packageSegments: string[],
    entrypoints: string[]
  ): void {
    const baseRoots = new Set<string>();
    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      baseRoots.add(workspaceRoot);
    }
    baseRoots.add(this.getAppInstallationPath());

    for (const root of baseRoots) {
      const moduleBase = path.join(root, 'node_modules', ...packageSegments);
      for (const entry of entrypoints) {
        candidates.push(path.join(moduleBase, entry));
      }
    }
  }

  static getMCPStandalonePath(): string {
    const userDataRuntimeDir = path.join(this.getUserDataPath(), 'runtime');
    const shimPath = path.join(userDataRuntimeDir, 'mcp-stdio-server.js');
    const stagedExecutablePath = path.join(
      userDataRuntimeDir,
      'dist-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.js'
    );

    if (fs.existsSync(shimPath)) {
      return shimPath;
    }

    if (fs.existsSync(stagedExecutablePath)) {
      return stagedExecutablePath;
    }

    console.warn(
      `⚠️ [PathManager] MCP standalone server not found in user runtime directory. Expected at ${stagedExecutablePath}`
    );

    return stagedExecutablePath;
  }

  static getMCPStandaloneRelativePath(): string {
    const cwd = process.cwd();

    if (process.env.NODE_ENV === 'development' || this.findWorkspaceRoot() !== null) {
      if (cwd.includes('/packages/desktop-app')) {
        return 'api/dist/standalone/mcp-stdio-server.js';
      }
      return 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';
    }

    return 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';
  }

  static getNodeExecutablePath(): string {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const userDataPath = this.getUserDataPath();
    const stableNodePath = path.join(
      userDataPath,
      'runtime',
      'dist-electron',
      'runtime',
      executableName
    );

    verboseLog(`[PathManager] Checking for bundled Node at: ${stableNodePath}`);

    if (fs.existsSync(stableNodePath)) {
      verboseLog(`[PathManager] Bundled Node exists, verifying it's usable...`);
      if (isUsableNodeBinary(stableNodePath)) {
        verboseLog(`[PathManager] ✅ Using bundled Node runtime: ${stableNodePath}`);
        return stableNodePath;
      } else {
        console.warn(`⚠️ [PathManager] Bundled Node exists but is not usable: ${stableNodePath}`);
      }
    } else {
      console.warn(`⚠️ [PathManager] Bundled Node runtime not found at: ${stableNodePath}`);
    }

    // Fallback to system node
    const systemNode = process.execPath;
    verboseLog(`[PathManager] Falling back to system Node: ${systemNode}`);

    if (isUsableNodeBinary(systemNode)) {
      verboseLog(`[PathManager] ✅ Using system Node runtime: ${systemNode}`);
      return systemNode;
    }

    console.error(
      `❌ [PathManager] FATAL: Neither bundled nor system Node is usable! ` +
        `Bundled: ${stableNodePath}, System: ${systemNode}`
    );

    // Return system node as last resort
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
    const candidatePaths: string[] = [];

    this.appendProviderModuleCandidates(
      candidatePaths,
      ['@google', 'gemini-cli'],
      ['cli.js', path.join('dist', 'index.js'), path.join('bin', 'gemini')]
    );

    const userDataPath = this.getUserDataPath();
    candidatePaths.push(
      path.join(userDataPath, 'provider-modules', 'gemini', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'gemini', 'bin', 'gemini')
    );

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
    const candidatePaths: string[] = [];

    this.appendProviderModuleCandidates(
      candidatePaths,
      ['@qwen-code', 'qwen-code'],
      ['cli.js', path.join('dist', 'cli.js'), 'index.js']
    );

    const userDataPath = this.getUserDataPath();
    candidatePaths.push(
      path.join(userDataPath, 'provider-modules', 'qwen', 'cli.js'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'bin', 'qwen'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'index.js'),
      path.join(userDataPath, 'provider-modules', 'qwen', 'dist', 'cli.js')
    );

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
    const userDataPath = this.getUserDataPath();
    const helperDir = path.join(userDataPath, 'runtime', 'dist-electron', 'runtime');
    const helperPath = path.join(helperDir, 'remote-tunnel-proxy.js');

    if (fs.existsSync(helperPath)) {
      return helperPath;
    }

    const sourceCandidates = [
      path.join(
        this.getAppInstallationPath(),
        'packages',
        'desktop-app',
        'dist-electron',
        'runtime',
        'remote-tunnel-proxy.js'
      ),
      path.join(
        this.getAppInstallationPath(),
        'dist-electron',
        'runtime',
        'remote-tunnel-proxy.js'
      ),
      path.join(this.getAppInstallationPath(), 'remote-tunnel-proxy.js'),
    ];

    for (const candidate of sourceCandidates) {
      if (fs.existsSync(candidate)) {
        try {
          fs.mkdirSync(helperDir, { recursive: true });
          fs.copyFileSync(candidate, helperPath);
          console.log(`📦 [PathManager] Installed remote tunnel proxy helper from ${candidate}`);
          return helperPath;
        } catch (error) {
          console.warn(
            `⚠️ [PathManager] Failed to copy remote tunnel helper from ${candidate}: ${
              error instanceof Error ? error.message : error
            }`
          );
        }
      }
    }

    throw new Error(
      `Remote tunnel proxy helper missing at ${helperPath}. Run "npm run sync:runtime-scripts" and restart the desktop app.`
    );
  }

  static getRemoteAccessGatewayPath(): string {
    const userDataPath = this.getUserDataPath();
    const helperDir = path.join(userDataPath, 'runtime', 'dist-electron', 'runtime');
    const helperPath = path.join(helperDir, 'remote-access-gateway.js');

    if (fs.existsSync(helperPath)) {
      return helperPath;
    }

    const sourceCandidates = [
      path.join(
        this.getAppInstallationPath(),
        'packages',
        'desktop-app',
        'dist-electron',
        'runtime',
        'remote-access-gateway.js'
      ),
      path.join(
        this.getAppInstallationPath(),
        'dist-electron',
        'runtime',
        'remote-access-gateway.js'
      ),
      path.join(this.getAppInstallationPath(), 'remote-access-gateway.js'),
    ];

    for (const candidate of sourceCandidates) {
      if (fs.existsSync(candidate)) {
        try {
          fs.mkdirSync(helperDir, { recursive: true });
          fs.copyFileSync(candidate, helperPath);
          console.log(`📦 [PathManager] Installed remote access gateway helper from ${candidate}`);
          return helperPath;
        } catch (error) {
          console.warn(
            `⚠️ [PathManager] Failed to copy remote access gateway helper from ${candidate}: ${
              error instanceof Error ? error.message : error
            }`
          );
        }
      }
    }

    throw new Error(
      `Remote access gateway helper missing at ${helperPath}. Run "npm run sync:runtime-scripts" and restart the desktop app.`
    );
  }
}
