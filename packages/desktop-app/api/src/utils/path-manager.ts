import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execPath } from 'process';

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
        console.log(`🗄️ [PathManager] Created user data directory: ${basePath}`);
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure user data directory ${basePath}:`, error);
    }

    return basePath;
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
    if (fs.existsSync(stableNodePath) && isUsableNodeBinary(stableNodePath)) {
      return stableNodePath;
    }

    console.warn(
      `⚠️ [PathManager] Node runtime not found in user data directory. Expected at ${stableNodePath}`
    );

    return stableNodePath;
  }

  static getAglitCliPath(): string {
    const appPath = this.getAppInstallationPath();

    const candidatePaths = [
      path.join(appPath, 'packages/desktop-app/cli/dist/index.js'),
      path.join(appPath, 'node_modules/@aglit-ai/cli/dist/index.js'),
      path.join(appPath, 'dist-electron/cli/index.js'),
    ];

    for (const candidatePath of candidatePaths) {
      try {
        if (fs.existsSync(candidatePath)) {
          return candidatePath;
        }
      } catch {
        // ignore
      }
    }

    return candidatePaths[0];
  }

  static getClaudeCliPath(): string {
    const candidatePaths: string[] = [];
    const userDataPath = this.getUserDataPath();
    const providerModulePath = path.join(userDataPath, 'provider-modules', 'claude', 'cli.js');
    candidatePaths.push(providerModulePath);

    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();

    const basePaths = new Set<string>();
    basePaths.add(appPath);
    if (workspaceRoot) {
      basePaths.add(workspaceRoot);
    }
    basePaths.add(process.cwd());

    for (const basePath of basePaths) {
      candidatePaths.push(path.join(basePath, 'node_modules/@anthropic-ai/claude-code/cli.js'));
      candidatePaths.push(path.join(basePath, 'node_modules/.bin/claude'));
      candidatePaths.push(
        path.join(basePath, 'app.asar.unpacked/node_modules/@anthropic-ai/claude-code/cli.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar.unpacked/node_modules/.bin/claude'));
      candidatePaths.push(
        path.join(basePath, 'app.asar/node_modules/@anthropic-ai/claude-code/cli.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/.bin/claude'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/@anthropic-ai/claude-code/cli.js'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/.bin/claude'));
    }

    for (const candidatePath of candidatePaths) {
      try {
        if (fs.existsSync(candidatePath)) {
          return path.resolve(candidatePath);
        }
      } catch {
        // ignore
      }
    }

    throw new Error(`Claude CLI executable not found. Checked:\n${candidatePaths.join('\n')}`);
  }

  static getCodexCliPath(): string {
    const candidatePaths: string[] = [];
    const userDataPath = this.getUserDataPath();
    const providerModulePath = path.join(
      userDataPath,
      'provider-modules',
      'codex',
      'bin',
      'codex.js'
    );
    candidatePaths.push(providerModulePath);

    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();

    const basePaths = new Set<string>();
    basePaths.add(appPath);
    if (workspaceRoot) {
      basePaths.add(workspaceRoot);
    }
    basePaths.add(process.cwd());

    for (const basePath of basePaths) {
      candidatePaths.push(path.join(basePath, 'node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'node_modules/.bin/codex'));
      candidatePaths.push(
        path.join(basePath, 'app.asar.unpacked/node_modules/@openai/codex/bin/codex.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar.unpacked/node_modules/.bin/codex'));
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/.bin/codex'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/.bin/codex'));
    }

    for (const candidatePath of candidatePaths) {
      try {
        if (fs.existsSync(candidatePath)) {
          return path.resolve(candidatePath);
        }
      } catch {
        // ignore
      }
    }

    return path.resolve(candidatePaths[0]);
  }

  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    return {
      AGLIT_AI_PATH: appPath,
    };
  }
}
