import { exec, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const execAsync = promisify(exec);
const commandExists = (command: string): boolean => {
  try {
    if (process.platform === 'win32') {
      execSync(`where ${command}`, { stdio: 'ignore' });
    } else {
      execSync(`which ${command}`, { stdio: 'ignore' });
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Supported GUI-based IDEs/editors for file opening.
 * Terminal-based editors (vim, neovim, emacs) are intentionally excluded.
 */
export type SupportedIDE =
  | 'cursor'
  | 'vscode'
  | 'vscode-insiders'
  | 'windsurf'
  | 'zed'
  | 'sublime'
  | 'intellij'
  | 'webstorm'
  | 'pycharm'
  | 'phpstorm'
  | 'rubymine'
  | 'goland'
  | 'clion'
  | 'rider'
  | 'android-studio'
  | 'xcode'
  | 'textedit';

interface IDEConfig {
  /** Display name for the IDE */
  displayName: string;
  /** CLI command to open files */
  cliCommand: string;
  /** macOS bundle identifier for process detection */
  bundleId?: string;
  /** Process name patterns to detect running instances */
  processPatterns: string[];
  /** Common installation paths on macOS */
  macPaths?: string[];
  /** CLI path inside the app bundle (macOS) - used when short command not in PATH */
  macCliPath?: string;
  /** Format function to build the CLI args for opening file at line */
  buildArgs: (filePath: string, line?: number, column?: number) => string[];
}

/**
 * IDE configurations with detection and opening strategies.
 * Ordered by priority - more commonly used IDEs first.
 */
const IDE_CONFIGS: Record<SupportedIDE, IDEConfig> = {
  cursor: {
    displayName: 'Cursor',
    cliCommand: 'cursor',
    bundleId: 'com.todesktop.230313mzl4w4u92',
    processPatterns: ['Cursor'],
    macPaths: ['/Applications/Cursor.app'],
    macCliPath: '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
    buildArgs: (filePath, line, column) => {
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return ['-g', `${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  vscode: {
    displayName: 'Visual Studio Code',
    cliCommand: 'code',
    bundleId: 'com.microsoft.VSCode',
    processPatterns: ['Code', 'Visual Studio Code'],
    macPaths: ['/Applications/Visual Studio Code.app'],
    macCliPath: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    buildArgs: (filePath, line, column) => {
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return ['-g', `${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  'vscode-insiders': {
    displayName: 'VS Code Insiders',
    cliCommand: 'code-insiders',
    bundleId: 'com.microsoft.VSCodeInsiders',
    processPatterns: ['Code - Insiders'],
    macPaths: ['/Applications/Visual Studio Code - Insiders.app'],
    macCliPath:
      '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders',
    buildArgs: (filePath, line, column) => {
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return ['-g', `${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  windsurf: {
    displayName: 'Windsurf',
    cliCommand: 'windsurf',
    bundleId: 'com.codeium.windsurf',
    processPatterns: ['Windsurf'],
    macPaths: ['/Applications/Windsurf.app'],
    macCliPath: '/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf',
    buildArgs: (filePath, line, column) => {
      // Windsurf uses VS Code-style args
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return ['-g', `${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  zed: {
    displayName: 'Zed',
    cliCommand: 'zed',
    bundleId: 'dev.zed.Zed',
    processPatterns: ['Zed'],
    macPaths: ['/Applications/Zed.app'],
    macCliPath: '/Applications/Zed.app/Contents/MacOS/cli',
    buildArgs: (filePath, line, column) => {
      // Zed uses file:line:column format
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return [`${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  sublime: {
    displayName: 'Sublime Text',
    cliCommand: 'subl',
    bundleId: 'com.sublimetext.4',
    processPatterns: ['Sublime Text'],
    macPaths: ['/Applications/Sublime Text.app'],
    macCliPath: '/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl',
    buildArgs: (filePath, line, column) => {
      // Sublime uses file:line:column format
      if (line !== undefined) {
        const loc = column !== undefined ? `${line}:${column}` : `${line}`;
        return [`${filePath}:${loc}`];
      }
      return [filePath];
    },
  },
  intellij: {
    displayName: 'IntelliJ IDEA',
    cliCommand: 'idea',
    bundleId: 'com.jetbrains.intellij',
    processPatterns: ['IntelliJ IDEA', 'idea'],
    macPaths: [
      '/Applications/IntelliJ IDEA.app',
      '/Applications/IntelliJ IDEA CE.app',
      '/Applications/IntelliJ IDEA Ultimate.app',
    ],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  webstorm: {
    displayName: 'WebStorm',
    cliCommand: 'webstorm',
    bundleId: 'com.jetbrains.WebStorm',
    processPatterns: ['WebStorm', 'webstorm'],
    macPaths: ['/Applications/WebStorm.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  pycharm: {
    displayName: 'PyCharm',
    cliCommand: 'pycharm',
    bundleId: 'com.jetbrains.pycharm',
    processPatterns: ['PyCharm', 'pycharm'],
    macPaths: ['/Applications/PyCharm.app', '/Applications/PyCharm CE.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  phpstorm: {
    displayName: 'PhpStorm',
    cliCommand: 'phpstorm',
    bundleId: 'com.jetbrains.PhpStorm',
    processPatterns: ['PhpStorm', 'phpstorm'],
    macPaths: ['/Applications/PhpStorm.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  rubymine: {
    displayName: 'RubyMine',
    cliCommand: 'rubymine',
    bundleId: 'com.jetbrains.rubymine',
    processPatterns: ['RubyMine', 'rubymine'],
    macPaths: ['/Applications/RubyMine.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  goland: {
    displayName: 'GoLand',
    cliCommand: 'goland',
    bundleId: 'com.jetbrains.goland',
    processPatterns: ['GoLand', 'goland'],
    macPaths: ['/Applications/GoLand.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  clion: {
    displayName: 'CLion',
    cliCommand: 'clion',
    bundleId: 'com.jetbrains.CLion',
    processPatterns: ['CLion', 'clion'],
    macPaths: ['/Applications/CLion.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  rider: {
    displayName: 'Rider',
    cliCommand: 'rider',
    bundleId: 'com.jetbrains.rider',
    processPatterns: ['Rider', 'rider'],
    macPaths: ['/Applications/Rider.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  'android-studio': {
    displayName: 'Android Studio',
    cliCommand: 'studio',
    bundleId: 'com.google.android.studio',
    processPatterns: ['Android Studio', 'studio'],
    macPaths: ['/Applications/Android Studio.app'],
    buildArgs: (filePath, line, column) => {
      const args = ['--line', String(line ?? 1)];
      if (column !== undefined) {
        args.push('--column', String(column));
      }
      args.push(filePath);
      return args;
    },
  },
  xcode: {
    displayName: 'Xcode',
    cliCommand: 'xed',
    bundleId: 'com.apple.dt.Xcode',
    processPatterns: ['Xcode'],
    macPaths: ['/Applications/Xcode.app'],
    buildArgs: (filePath, line) => {
      if (line !== undefined) {
        return ['--line', String(line), filePath];
      }
      return [filePath];
    },
  },
  textedit: {
    displayName: 'TextEdit',
    cliCommand: 'open',
    bundleId: 'com.apple.TextEdit',
    processPatterns: ['TextEdit'],
    macPaths: ['/System/Applications/TextEdit.app', '/Applications/TextEdit.app'],
    buildArgs: filePath => {
      // TextEdit doesn't support line numbers, just open the file
      return ['-a', 'TextEdit', filePath];
    },
  },
};

/** Priority order for IDE detection */
const IDE_PRIORITY: SupportedIDE[] = [
  'cursor',
  'vscode',
  'vscode-insiders',
  'windsurf',
  'zed',
  'sublime',
  'webstorm',
  'intellij',
  'pycharm',
  'phpstorm',
  'goland',
  'rubymine',
  'clion',
  'rider',
  'android-studio',
  'xcode',
];

export interface OpenInEditorOptions {
  /** File path to open */
  filePath: string;
  /** Workspace folder or .code-workspace file to open/reuse before opening the file */
  workspacePath?: string;
  /** Line number (1-indexed for display, will be converted as needed) */
  line?: number;
  /** Column number (1-indexed) */
  column?: number;
  /** Whether to bring the IDE window to focus */
  focus?: boolean;
}

export interface OpenInEditorResult {
  success: boolean;
  ide?: SupportedIDE;
  displayName?: string;
  error?: string;
}

/**
 * Service for opening files in GUI-based IDEs/editors.
 * Handles IDE detection (running processes first, then installed apps) and
 * file opening with line/column navigation.
 */
export class FileEditorUIService {
  private static runningIDECache: { ide: SupportedIDE; timestamp: number } | null = null;
  private static installedIDECache: { ides: SupportedIDE[]; timestamp: number } | null = null;
  private static readonly CACHE_TTL_MS = 30000; // 30 seconds
  private static readonly WORKSPACE_MARKERS = [
    '.git',
    'pnpm-workspace.yaml',
    'package.json',
    'pyproject.toml',
    'Cargo.toml',
    'go.mod',
    'Gemfile',
    'composer.json',
    'build.gradle',
    'settings.gradle',
    'pom.xml',
  ];

  /**
   * Open a file in an IDE at a specific line/column.
   * Detection priority:
   * 1. Currently running IDE with working CLI
   * 2. Any installed IDE with working CLI
   * 3. Running IDE via `open -a` (no line number support)
   * 4. TextEdit as final fallback (macOS)
   */
  static async openInEditor(options: OpenInEditorOptions): Promise<OpenInEditorResult> {
    const { filePath, line, column, focus = true } = options;
    const workspacePath = options.workspacePath ?? this.resolveWorkspacePath(filePath);

    try {
      // Build list of IDEs to try in priority order
      const idesToTry: SupportedIDE[] = [];

      // 1. Add running IDE first
      const runningIDE = await this.detectRunningIDE();
      if (runningIDE) {
        idesToTry.push(runningIDE);
      }

      // 2. Add installed IDEs
      const installedIDEs = await this.detectInstalledIDEs();
      for (const ide of installedIDEs) {
        if (!idesToTry.includes(ide)) {
          idesToTry.push(ide);
        }
      }

      // Try each IDE's CLI command until one works
      for (const ideToUse of idesToTry) {
        const config = IDE_CONFIGS[ideToUse];
        const args = this.buildOpenArgs(ideToUse, filePath, line, column, workspacePath);
        const argsStr = args.map(a => `"${a.replace(/"/g, '\\"')}"`).join(' ');

        // Try short CLI command first
        const cliCommand = `${config.cliCommand} ${argsStr}`;
        try {
          await execAsync(cliCommand);
          return {
            success: true,
            ide: ideToUse,
            displayName: config.displayName,
          };
        } catch (cliError: any) {
          // If short command not found, try the full path CLI on macOS
          if (
            cliError?.message?.includes('command not found') &&
            process.platform === 'darwin' &&
            config.macCliPath &&
            fs.existsSync(config.macCliPath)
          ) {
            try {
              const fullPathCommand = `"${config.macCliPath}" ${argsStr}`;
              await execAsync(fullPathCommand);
              return {
                success: true,
                ide: ideToUse,
                displayName: config.displayName,
              };
            } catch {
              // Full path CLI also failed, try next IDE
              continue;
            }
          }
          // Other error or no macCliPath, try next IDE
          continue;
        }
      }

      // 3. If all CLIs failed but we have a running IDE, try `open -a` (loses line number)
      if (runningIDE && process.platform === 'darwin') {
        const config = IDE_CONFIGS[runningIDE];
        if (config.macPaths && config.macPaths.length > 0) {
          const appPath = config.macPaths.find(p => fs.existsSync(p));
          if (appPath) {
            const openCommand = `open -a "${appPath}" "${filePath.replace(/"/g, '\\"')}"`;
            await execAsync(openCommand);
            return {
              success: true,
              ide: runningIDE,
              displayName: config.displayName + ' (no line number - CLI not installed)',
            };
          }
        }
      }

      // 4. Fall back to TextEdit on macOS
      if (process.platform === 'darwin') {
        const config = IDE_CONFIGS['textedit'];
        const args = config.buildArgs(filePath, line, column);
        const openCommand = `${config.cliCommand} ${args.map(a => `"${a.replace(/"/g, '\\"')}"`).join(' ')}`;
        await execAsync(openCommand);
        return {
          success: true,
          ide: 'textedit',
          displayName: config.displayName,
        };
      }

      return {
        success: false,
        error: 'No supported editor with working CLI detected.',
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Failed to open file in editor: ${error?.message ?? String(error)}`,
      };
    }
  }

  /**
   * Detect currently running IDEs by checking process list.
   * Returns the first running IDE found in priority order.
   */
  static async detectRunningIDE(): Promise<SupportedIDE | null> {
    // Check cache
    if (this.runningIDECache && Date.now() - this.runningIDECache.timestamp < this.CACHE_TTL_MS) {
      return this.runningIDECache.ide;
    }

    try {
      if (process.platform === 'darwin') {
        // On macOS, use AppleScript to get running apps (more reliable than ps)
        const { stdout } = await execAsync(
          `osascript -e 'tell application "System Events" to get name of every process whose background only is false'`
        );
        const runningApps = stdout.toLowerCase();

        for (const ideId of IDE_PRIORITY) {
          const config = IDE_CONFIGS[ideId];
          const isRunning = config.processPatterns.some(pattern =>
            runningApps.includes(pattern.toLowerCase())
          );
          if (isRunning) {
            this.runningIDECache = { ide: ideId, timestamp: Date.now() };
            return ideId;
          }
        }
      } else {
        // On Linux/Windows, use process list
        const { stdout } = await execAsync(process.platform === 'win32' ? 'tasklist' : 'ps aux');
        const processOutput = stdout.toLowerCase();

        for (const ideId of IDE_PRIORITY) {
          const config = IDE_CONFIGS[ideId];
          const isRunning = config.processPatterns.some(pattern =>
            processOutput.includes(pattern.toLowerCase())
          );
          if (isRunning) {
            this.runningIDECache = { ide: ideId, timestamp: Date.now() };
            return ideId;
          }
        }
      }
    } catch (error) {
      console.warn('[FileEditorUIService] Failed to detect running IDE:', error);
    }

    return null;
  }

  private static buildOpenArgs(
    ide: SupportedIDE,
    filePath: string,
    line?: number,
    column?: number,
    workspacePath?: string
  ): string[] {
    const fileArgs = IDE_CONFIGS[ide].buildArgs(filePath, line, column);
    if (!workspacePath || workspacePath === filePath) {
      return fileArgs;
    }

    if (ide === 'cursor' || ide === 'vscode' || ide === 'vscode-insiders' || ide === 'windsurf') {
      return ['--reuse-window', workspacePath, ...fileArgs];
    }

    return fileArgs;
  }

  static resolveWorkspacePath(filePath: string): string | undefined {
    const normalizedFilePath = path.resolve(filePath);
    if (normalizedFilePath.endsWith('.code-workspace')) {
      return normalizedFilePath;
    }

    let currentDir =
      fs.existsSync(normalizedFilePath) && fs.statSync(normalizedFilePath).isDirectory()
        ? normalizedFilePath
        : path.dirname(normalizedFilePath);
    const homeDir = path.resolve(
      process.env.HOME || process.env.USERPROFILE || path.parse(currentDir).root
    );

    while (currentDir && currentDir !== path.dirname(currentDir)) {
      try {
        const workspaceFile = fs
          .readdirSync(currentDir)
          .filter(entry => entry.endsWith('.code-workspace'))
          .sort()[0];
        if (workspaceFile) {
          return path.join(currentDir, workspaceFile);
        }

        if (this.WORKSPACE_MARKERS.some(marker => fs.existsSync(path.join(currentDir, marker)))) {
          return currentDir;
        }
      } catch {
        // Keep walking up; inaccessible parent directories are not fatal.
      }

      if (currentDir === homeDir) {
        break;
      }
      currentDir = path.dirname(currentDir);
    }

    return path.dirname(normalizedFilePath);
  }

  /**
   * Detect installed IDEs by checking for CLI commands and app paths.
   * Returns list of installed IDEs in priority order.
   */
  static async detectInstalledIDEs(): Promise<SupportedIDE[]> {
    // Check cache
    if (
      this.installedIDECache &&
      Date.now() - this.installedIDECache.timestamp < this.CACHE_TTL_MS
    ) {
      return this.installedIDECache.ides;
    }

    const installed: SupportedIDE[] = [];

    for (const ideId of IDE_PRIORITY) {
      const config = IDE_CONFIGS[ideId];
      let isInstalled = false;

      // Check CLI command availability
      if (commandExists(config.cliCommand)) {
        isInstalled = true;
      } else {
        // CLI not in PATH, check app paths on macOS
        if (process.platform === 'darwin' && config.macPaths) {
          isInstalled = config.macPaths.some(appPath => fs.existsSync(appPath));
        }
      }

      if (isInstalled) {
        installed.push(ideId);
      }
    }

    this.installedIDECache = { ides: installed, timestamp: Date.now() };
    return installed;
  }

  /**
   * Get list of all supported IDEs with their display names.
   */
  static getSupportedIDEs(): Array<{ id: SupportedIDE; displayName: string }> {
    return IDE_PRIORITY.map(id => ({
      id,
      displayName: IDE_CONFIGS[id].displayName,
    }));
  }

  /**
   * Check if a specific IDE is available (running or installed).
   */
  static async isIDEAvailable(ideId: SupportedIDE): Promise<boolean> {
    const config = IDE_CONFIGS[ideId];
    if (!config) return false;

    // Check if CLI is available
    if (commandExists(config.cliCommand)) {
      return true;
    } else {
      // Check macOS app paths
      if (process.platform === 'darwin' && config.macPaths) {
        return config.macPaths.some(appPath => fs.existsSync(appPath));
      }
    }

    return false;
  }

  /**
   * Clear cached IDE detection results.
   */
  static clearCache(): void {
    this.runningIDECache = null;
    this.installedIDECache = null;
  }
}
