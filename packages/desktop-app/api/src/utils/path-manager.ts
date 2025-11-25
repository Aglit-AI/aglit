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

type ProviderCliConfig = {
  providerId: string;
  providerName: string;
  packageSegments: string[];
  legacyRelatives: string[][];
  packageRelatives?: string[][];
  installationHint?: string;
};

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

  static getDesktopLogDirectory(): string {
    const override = process.env.AGLIT_DESKTOP_LOG_DIR;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }

    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai', 'desktop-app');
    }

    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      return path.join(localAppData, '@aglit-ai', 'desktop-app', 'logs');
    }

    return path.join(this.getUserDataPath(), 'logs');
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

    // Prefer user runtime copies first
    const userDataRuntimeDir = path.join(this.getUserDataPath(), 'runtime');
    const userCandidates = [
      path.join(
        userDataRuntimeDir,
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(userDataRuntimeDir, 'mcp-stdio-server.js'),
    ];
    userCandidates.forEach(candidate => pushCandidate(candidate));

    const appInstallationPath = this.getAppInstallationPath();
    if (appInstallationPath) {
      [
        path.join(
          appInstallationPath,
          'dist-electron',
          'desktop-app',
          'standalone',
          'mcp-stdio-server.js'
        ),
        path.join(
          appInstallationPath,
          'app.asar.unpacked',
          'dist-electron',
          'desktop-app',
          'standalone',
          'mcp-stdio-server.js'
        ),
      ].forEach(candidate => pushCandidate(candidate));
    }

    const runtimeDir = path.join(this.getUserDataPath(), 'runtime');
    const preferredPath = path.join(
      runtimeDir,
      'dist-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.js'
    );
    if (fs.existsSync(preferredPath)) {
      return path.resolve(preferredPath);
    }

    if (!process.resourcesPath) {
      const devCandidates = this.getBundledResourceCandidates([
        ['dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'],
      ]);
      for (const candidate of devCandidates) {
        if (fs.existsSync(candidate)) {
          return path.resolve(candidate);
        }
      }
    }

    throw new Error(
      `MCP standalone server not found at ${preferredPath}.\n` +
        `Launch the desktop app to reinstall the runtime (removing ~/.aglit-ai/runtime will force it).`
    );
  }

  static getMCPStandaloneRelativePath(): string {
    // Reference relative to the staged runtime so logs/configs look the same in dev and prod
    return path.join('dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js');
  }

  static getNodeExecutablePath(): string {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const override = process.env.AGLIT_NODE_RUNTIME_PATH;
    const candidates: string[] = [];

    if (override) {
      candidates.push(path.resolve(override));
    }

    const userRuntimePath = path.join(this.getUserDataPath(), 'runtime', executableName);
    candidates.push(userRuntimePath);

    const bundledCandidates = this.getBundledResourceCandidates([
      ['dist-electron', 'runtime', executableName],
      ['runtime', executableName],
    ]);
    candidates.push(...bundledCandidates);

    for (const candidate of candidates) {
      if (isUsableNodeBinary(candidate)) {
        verboseLog(`[PathManager] Using Node runtime from ${candidate}`);
        return candidate;
      }
    }

    throw new Error(
      `Bundled Node runtime not found. Paths checked:\n${candidates.join(
        '\n'
      )}\nLaunch the desktop app to reinstall the runtime (removing ~/.aglit-ai/runtime will force it).`
    );
  }

  static getClaudeCliPath(): string {
    return this.resolveProviderCliPath({
      providerId: 'claude',
      providerName: 'Claude',
      packageSegments: ['@anthropic-ai', 'claude-code'],
      legacyRelatives: [['cli.js'], ['bin', 'claude']],
      packageRelatives: [['cli.js']],
    });
  }

  static getCodexCliPath(): string {
    return this.resolveProviderCliPath({
      providerId: 'codex',
      providerName: 'Codex',
      packageSegments: ['@openai', 'codex'],
      legacyRelatives: [['bin', 'codex.js'], ['codex.js']],
      packageRelatives: [['bin', 'codex.js']],
    });
  }

  static getGeminiCliPath(): string {
    return this.resolveProviderCliPath({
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
    });
  }

  static getQwenCliPath(): string {
    return this.resolveProviderCliPath({
      providerId: 'qwen',
      providerName: 'Qwen',
      packageSegments: ['@qwen-code', 'qwen-code'],
      legacyRelatives: [['cli.js'], ['bin', 'qwen'], ['index.js'], ['dist', 'cli.js']],
      packageRelatives: [['cli.js']],
    });
  }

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

  static getProviderModuleInstallerPath(): string {
    const candidates = this.getProviderModuleInstallerCandidates();

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `Provider module installer not found.\n` + `Paths checked:\n${candidates.join('\n')}`
    );
  }

  static getProviderModuleInstallerCandidates(): string[] {
    return this.getBundledResourceCandidates([
      ['dist-electron', 'desktop-app', 'scripts', 'install-provider-modules.js'],
      ['dist-electron', 'runtime', 'scripts', 'install-provider-modules.js'],
      ['dist-electron', 'runtime', 'install-provider-modules.js'],
      ['desktop-app', 'scripts', 'install-provider-modules.js'],
      ['scripts', 'install-provider-modules.js'],
    ]);
  }

  static getMCPServerInstallerPath(): string {
    const candidates = this.getMCPServerInstallerCandidates();

    for (const candidatePath of candidates) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    throw new Error(
      `MCP server installer not found.\n` + `Paths checked:\n${candidates.join('\n')}`
    );
  }

  static getMCPServerInstallerCandidates(): string[] {
    return this.getBundledResourceCandidates([
      ['dist-electron', 'desktop-app', 'scripts', 'install-mcp-server.js'],
      ['dist-electron', 'runtime', 'scripts', 'install-mcp-server.js'],
      ['dist-electron', 'runtime', 'install-mcp-server.js'],
      ['desktop-app', 'scripts', 'install-mcp-server.js'],
      ['scripts', 'install-mcp-server.js'],
    ]);
  }

  static getCliCaptureHelperCandidates(): string[] {
    return this.getBundledResourceCandidates([
      ['dist-electron', 'desktop-app', 'scripts', 'cli-capture-helper.js'],
      ['dist-electron', 'runtime', 'cli-capture-helper.js'],
      ['desktop-app', 'scripts', 'cli-capture-helper.js'],
    ]);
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
      // Check app.asar.unpacked first for executable scripts that need to run outside the archive
      pushCandidate(path.join(base, 'app.asar.unpacked'));
      pushCandidate(path.join(base, 'app.asar'));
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

  private static resolveProviderCliPath(config: ProviderCliConfig): string {
    const userDataPath = this.getUserDataPath();
    const legacyCandidates = config.legacyRelatives.map(relative =>
      path.join(userDataPath, 'provider-modules', config.providerId, ...relative)
    );

    const packageRelatives = config.packageRelatives ?? config.legacyRelatives;
    const bundledCandidates = this.getBundledResourceCandidates(
      packageRelatives.map(relative => ['node_modules', ...config.packageSegments, ...relative])
    );

    const candidatePaths = [...legacyCandidates, ...bundledCandidates];

    for (const candidatePath of candidatePaths) {
      if (fs.existsSync(candidatePath)) {
        return path.resolve(candidatePath);
      }
    }

    const installationHint =
      config.installationHint ??
      'Re-run the desktop app installer or run `pnpm install` from the workspace to restore provider CLIs.';

    throw new Error(
      `${config.providerName} CLI executable not found.\n` +
        `Paths checked:\n${candidatePaths.join('\n')}\n${installationHint}`
    );
  }
}
