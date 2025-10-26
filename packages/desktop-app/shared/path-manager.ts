// Path utilities for dynamic path detection and MCP server configuration.

import { execSync, spawnSync } from 'child_process';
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
  /**
   * Find the workspace/monorepo root by walking up the directory tree.
   * Looks for a directory containing both 'packages' and 'package.json'.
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
        // Continue searching if we can't read package.json.
      }

      currentDir = path.dirname(currentDir);
    }

    return fallbackCandidate;
  }

  /**
   * Get the app installation path based on the current execution environment.
   * Works across development, bundled app, and custom installation scenarios.
   */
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

  /**
   * Get the user data directory that all agents should use for storage.
   * Always resolves to the ~/.aglit-ai folder regardless of execution context.
   */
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

  /**
   * Get the full path to the MCP standalone server.
   * ALWAYS returns an absolute path that works regardless of cwd.
   */
  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();
    const overridePath = process.env.AGLIT_AI_PATH ? path.resolve(process.env.AGLIT_AI_PATH) : null;

    const baseCandidates = new Set<string>();
    if (appPath) baseCandidates.add(appPath);
    if (workspaceRoot) baseCandidates.add(workspaceRoot);
    if (overridePath) baseCandidates.add(overridePath);
    baseCandidates.add(process.cwd());

    const userDataRuntimeDir = path.join(this.getUserDataPath(), 'runtime');

    const candidatePaths: string[] = [
      path.join(
        userDataRuntimeDir,
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
    ];

    for (const basePath of baseCandidates) {
      candidatePaths.push(
        path.join(basePath, 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
        path.join(
          basePath,
          'app.asar/node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'
        ),
        path.join(basePath, 'app.asar/dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'app.asar.unpacked/dist/standalone/mcp-stdio-server.js'),
        path.join(
          basePath,
          'app.asar.unpacked/dist-electron/desktop-app/standalone/mcp-stdio-server.js'
        ),
        path.join(basePath, 'app/dist/standalone/mcp-stdio-server.js')
      );
    }

    candidatePaths.push(
      path.resolve('packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
      path.resolve('dist/standalone/mcp-stdio-server.js')
    );

    const uniqueCandidates = candidatePaths.filter(
      (candidate, index) => candidatePaths.indexOf(candidate) === index
    );

    try {
      for (const candidatePath of uniqueCandidates) {
        if (fs.existsSync(candidatePath)) {
          return path.resolve(candidatePath);
        }
      }
    } catch {
      /* ignore */
    }

    const fallbackPath = uniqueCandidates[0]
      ? path.resolve(uniqueCandidates[0])
      : path.resolve('packages/desktop-app/api/dist/standalone/mcp-stdio-server.js');

    console.warn(
      `⚠️ [PathManager] Unable to locate MCP standalone server. Falling back to default path: ${fallbackPath}`
    );

    return fallbackPath;
  }

  /**
   * Get the relative path to the MCP standalone server for Claude Desktop configuration.
   */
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

  /**
   * Get the path to the appropriate Node.js executable.
   */
  static getNodeExecutablePath(): string {
    const override = process.env.AGLIT_NODE_PATH;
    if (override) {
      const resolvedOverride = path.resolve(override);
      if (fs.existsSync(resolvedOverride) && isUsableNodeBinary(resolvedOverride)) {
        return resolvedOverride;
      }
    }

    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidates = new Set<string>();

    const userDataPath = this.getUserDataPath();
    const stableNodePath = path.join(
      userDataPath,
      'runtime',
      'dist-electron',
      'runtime',
      executableName
    );
    candidates.add(stableNodePath);

    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      candidates.add(path.join(resourcesPath, 'runtime', executableName));
      candidates.add(path.join(resourcesPath, 'app.asar.unpacked', 'runtime', executableName));

      if (process.platform === 'darwin') {
        candidates.add(
          path.join(resourcesPath, '..', 'app.asar.unpacked', 'runtime', executableName)
        );
      }
    }

    const appPath = this.getAppInstallationPath();
    candidates.add(path.join(appPath, 'runtime', executableName));
    candidates.add(path.join(appPath, 'dist-electron', 'runtime', executableName));

    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      candidates.add(
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'dist-electron',
          'runtime',
          executableName
        )
      );
    }

    for (const candidate of candidates) {
      try {
        const exists = fs.existsSync(candidate);
        const isStablePath = candidate.includes('.aglit-ai/runtime');
        if (exists && isStablePath) {
          try {
            const stats = fs.statSync(candidate);
            if (stats.mode & 0o111) {
              return candidate;
            }
          } catch {
            // ignore and continue
          }
        }

        const isUsable = exists ? isUsableNodeBinary(candidate) : false;
        if (exists && isUsable) {
          return candidate;
        }
      } catch {
        /* ignore */
      }
    }

    if (process.versions?.electron) {
      try {
        const systemNodePath = execSync(process.platform === 'win32' ? 'where node' : 'which node', {
          encoding: 'utf8',
        })
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(Boolean);

        if (systemNodePath) {
          return systemNodePath;
        }
      } catch {
        /* ignore */
      }

      return executableName;
    }

    return process.execPath;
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
        /* ignore */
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
        /* ignore */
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
        /* ignore */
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
