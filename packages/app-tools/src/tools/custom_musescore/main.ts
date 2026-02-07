#!/usr/bin/env -S npx ts-node
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type MuseScoreAction =
  | 'check_install'
  | 'install_musescore'
  | 'install_mcp_plugin'
  | 'open_app'
  | 'view_app';

type MuseScoreInput = {
  action: MuseScoreAction;
  appId?: string;
  waitMs?: number;
  updateLiveStream?: boolean;
  force?: boolean;
  installPlugin?: boolean;
  pluginUrl?: string;
  pluginPath?: string;
  localPluginPath?: string;
  overwritePlugin?: boolean;
};

type MuseScoreOutput = {
  success: boolean;
  action: MuseScoreAction;
  appId: string;
  installed?: boolean;
  executablePath?: string;
  pluginInstalled?: boolean;
  pluginPath?: string;
  installMethod?: string;
  attempts?: string[];
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  streamUpdated?: boolean;
  streamMessage?: string;
  message?: string;
  nextSteps?: string[];
  error?: string;
};

const DEFAULT_APP_ID = 'org.musescore.MuseScore';
const DEFAULT_WAIT_MS = 800;
const DEFAULT_PLUGIN_FILE = 'musescore-mcp-websocket.qml';
const DEFAULT_PLUGIN_URL =
  'https://raw.githubusercontent.com/ghchen99/mcp-musescore/main/musescore-mcp-websocket.qml';
const MUSESCORE_DOWNLOAD_URL = 'https://musescore.org/en/download';
const VIEW_TIMEOUT_MS = 15000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);

    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
};

const normalizeInput = (raw: Record<string, unknown>): MuseScoreInput => {
  const action = (parseString(raw.action) || 'check_install') as MuseScoreAction;
  const allowed: MuseScoreAction[] = [
    'check_install',
    'install_musescore',
    'install_mcp_plugin',
    'open_app',
    'view_app',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    appId: parseString(raw.appId),
    waitMs: waitMs !== undefined ? Math.max(0, Math.min(10000, waitMs)) : DEFAULT_WAIT_MS,
    updateLiveStream: parseBoolean(raw.updateLiveStream) ?? true,
    force: parseBoolean(raw.force) ?? false,
    installPlugin: parseBoolean(raw.installPlugin) ?? true,
    pluginUrl: parseString(raw.pluginUrl),
    pluginPath: parseString(raw.pluginPath),
    localPluginPath: parseString(raw.localPluginPath),
    overwritePlugin: parseBoolean(raw.overwritePlugin) ?? false,
  };
};

const hasCommand = (command: string): boolean => {
  try {
    const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    execSync(probe, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const runCommand = (command: string): { ok: boolean; stdout: string; stderr: string } => {
  try {
    const stdout = execSync(command, {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    return { ok: true, stdout: stdout || '', stderr: '' };
  } catch (error: any) {
    return {
      ok: false,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr:
        (typeof error?.stderr === 'string' ? error.stderr : '') ||
        (error instanceof Error ? error.message : String(error)),
    };
  }
};

const safeWhich = (names: string[]): string | undefined => {
  for (const name of names) {
    try {
      const probe = process.platform === 'win32' ? `where ${name}` : `which ${name}`;
      const output = execSync(probe, {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }).trim();
      if (output) {
        return output.split(/\r?\n/)[0]?.trim() || undefined;
      }
    } catch {
      // continue
    }
  }
  return undefined;
};

const resolveMuseScoreExecutable = (): string | undefined => {
  const envPath = parseString(process.env.MUSESCORE_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(pf, 'MuseScore 4', 'bin', 'MuseScore4.exe'),
      path.join(pf, 'MuseScore 4', 'bin', 'MuseScore.exe'),
      path.join(pfx86, 'MuseScore 4', 'bin', 'MuseScore4.exe'),
      path.join(pfx86, 'MuseScore 4', 'bin', 'MuseScore.exe'),
      path.join(pf, 'MuseScore 3', 'bin', 'MuseScore3.exe'),
      path.join(pf, 'MuseScore 3', 'bin', 'MuseScore.exe'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return safeWhich(['musescore4', 'MuseScore4', 'musescore3', 'MuseScore3', 'musescore']);
  }

  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/MuseScore 4.app/Contents/MacOS/mscore',
      '/Applications/MuseScore 3.app/Contents/MacOS/mscore',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return safeWhich(['mscore', 'musescore4', 'musescore']);
  }

  return safeWhich(['musescore4', 'musescore3', 'musescore', 'mscore']);
};

const resolvePluginDirectories = (): string[] => {
  const docsDir = path.join(os.homedir(), 'Documents');
  return [path.join(docsDir, 'MuseScore4', 'Plugins'), path.join(docsDir, 'MuseScore3', 'Plugins')];
};

const resolveExistingPluginPath = (): string | undefined => {
  for (const dir of resolvePluginDirectories()) {
    const candidate = path.join(dir, DEFAULT_PLUGIN_FILE);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
};

const resolveTargetPluginPath = (input: MuseScoreInput): string => {
  if (input.pluginPath) {
    return path.resolve(input.pluginPath);
  }

  const existing = resolveExistingPluginPath();
  if (existing) return existing;

  return path.join(resolvePluginDirectories()[0], DEFAULT_PLUGIN_FILE);
};

const checkInstall = (input: MuseScoreInput): MuseScoreOutput => {
  const executablePath = resolveMuseScoreExecutable();
  const pluginPath = resolveExistingPluginPath();

  return {
    success: true,
    action: 'check_install',
    appId: input.appId || DEFAULT_APP_ID,
    installed: Boolean(executablePath),
    executablePath,
    pluginInstalled: Boolean(pluginPath),
    pluginPath,
    message: executablePath
      ? 'MuseScore is installed.'
      : `MuseScore is not installed. Use action=install_musescore or download from ${MUSESCORE_DOWNLOAD_URL}`,
  };
};

const installMuseScore = async (
  input: MuseScoreInput
): Promise<{
  installed: boolean;
  executablePath?: string;
  installMethod?: string;
  attempts: string[];
}> => {
  const alreadyInstalled = resolveMuseScoreExecutable();
  if (alreadyInstalled && !input.force) {
    return {
      installed: true,
      executablePath: alreadyInstalled,
      installMethod: 'already_installed',
      attempts: [],
    };
  }

  const attempts: string[] = [];
  const commands: Array<{ method: string; command: string }> = [];

  if (process.platform === 'win32') {
    if (hasCommand('winget')) {
      commands.push({
        method: 'winget',
        command:
          'winget install --id MuseScore.MuseScore --exact --accept-source-agreements --accept-package-agreements --silent',
      });
    }
    if (hasCommand('choco')) {
      commands.push({ method: 'choco', command: 'choco install musescore -y' });
    }
    if (hasCommand('scoop')) {
      commands.push({ method: 'scoop', command: 'scoop install musescore' });
    }
  } else if (process.platform === 'darwin') {
    if (hasCommand('brew')) {
      commands.push({ method: 'brew', command: 'brew install --cask musescore' });
    }
  } else {
    if (hasCommand('flatpak')) {
      commands.push({
        method: 'flatpak',
        command: 'flatpak install -y flathub org.musescore.MuseScore',
      });
    }
    if (hasCommand('apt-get')) {
      commands.push({
        method: 'apt-get',
        command: 'sudo apt-get update && sudo apt-get install -y musescore',
      });
    }
    if (hasCommand('dnf')) {
      commands.push({ method: 'dnf', command: 'sudo dnf install -y musescore' });
    }
    if (hasCommand('pacman')) {
      commands.push({ method: 'pacman', command: 'sudo pacman -S --noconfirm musescore' });
    }
  }

  for (const candidate of commands) {
    attempts.push(candidate.method);
    const result = runCommand(candidate.command);
    if (!result.ok) {
      continue;
    }

    await sleep(1200);
    const executablePath = resolveMuseScoreExecutable();
    if (executablePath) {
      return {
        installed: true,
        executablePath,
        installMethod: candidate.method,
        attempts,
      };
    }
  }

  return {
    installed: false,
    attempts,
  };
};

const installMcpPlugin = async (
  input: MuseScoreInput
): Promise<{ pluginInstalled: boolean; pluginPath: string; source: string }> => {
  const pluginPath = resolveTargetPluginPath(input);
  const pluginDir = path.dirname(pluginPath);

  if (fs.existsSync(pluginPath) && !input.overwritePlugin && !input.force) {
    return {
      pluginInstalled: true,
      pluginPath,
      source: 'existing',
    };
  }

  let pluginContents = '';
  let source = '';

  if (input.localPluginPath) {
    const sourcePath = path.resolve(input.localPluginPath);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`localPluginPath not found: ${sourcePath}`);
    }
    pluginContents = fs.readFileSync(sourcePath, 'utf8');
    source = sourcePath;
  } else {
    const pluginUrl = input.pluginUrl || DEFAULT_PLUGIN_URL;
    const response = await fetch(pluginUrl);
    if (!response.ok) {
      throw new Error(
        `Failed to download MuseScore MCP plugin (${response.status}) from ${pluginUrl}`
      );
    }
    pluginContents = await response.text();
    source = pluginUrl;
  }

  if (!pluginContents.trim()) {
    throw new Error('Downloaded plugin content was empty.');
  }

  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(pluginPath, pluginContents, 'utf8');

  return {
    pluginInstalled: true,
    pluginPath,
    source,
  };
};

const openMuseScore = async (
  input: MuseScoreInput
): Promise<{ executablePath: string; message: string }> => {
  const executablePath = resolveMuseScoreExecutable();
  if (!executablePath) {
    throw new Error(
      `MuseScore is not installed. Run action=install_musescore or install manually from ${MUSESCORE_DOWNLOAD_URL}`
    );
  }

  const child = spawn(executablePath, [], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  await sleep(input.waitMs ?? DEFAULT_WAIT_MS);

  return {
    executablePath,
    message: 'MuseScore launch requested.',
  };
};

const viewMuseScore = async (
  input: MuseScoreInput
): Promise<{ view?: MuseScoreOutput['view']; message?: string }> => {
  const appId = input.appId || DEFAULT_APP_ID;
  try {
    const response = await withTimeout(
      runTool({
        toolName: 'p1_desktop',
        args: {
          action: 'view',
          appId,
        },
        reason: 'View MuseScore app',
      }),
      VIEW_TIMEOUT_MS,
      'Timed out while refreshing MuseScore live stream view.'
    );
    const viewResult = unwrapToolResult(response) || {};
    const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
    const vision = window?.vision || viewResult.vision || {};

    return {
      view: {
        indexPath: vision?.indexPath,
        indexUri: vision?.indexUri,
        windowId: window?.windowId || viewResult.windowId,
      },
    };
  } catch (error: any) {
    return {
      message:
        `Could not capture MuseScore view via p1_desktop (${error?.message || String(error)}). ` +
        'The app may still be opening or appId may differ on this platform.',
    };
  }
};

const nextSteps = (): string[] => [
  'Open MuseScore with a score loaded.',
  'In MuseScore, open Plugins > Plugin Manager and enable "MuseScore API Server".',
  'Run Plugins > MuseScore API Server to start the WebSocket bridge on port 8765.',
];

const updateLiveStreamView = async (
  input: MuseScoreInput,
  output: MuseScoreOutput
): Promise<void> => {
  const streamResult = await viewMuseScore(input);
  output.view = streamResult.view;
  output.streamUpdated = Boolean(streamResult.view);
  if (streamResult.message) {
    output.streamMessage = streamResult.message;
  }
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const output: MuseScoreOutput = {
    success: true,
    action: input.action,
    appId: input.appId || DEFAULT_APP_ID,
  };

  let handledViewAction = false;

  try {
    if (input.action === 'check_install') {
      const status = checkInstall(input);
      Object.assign(output, status);
    } else if (input.action === 'install_mcp_plugin') {
      const plugin = await installMcpPlugin(input);
      output.pluginInstalled = plugin.pluginInstalled;
      output.pluginPath = plugin.pluginPath;
      output.message = `MuseScore MCP plugin installed from ${plugin.source}`;
      output.nextSteps = nextSteps();
    } else if (input.action === 'install_musescore') {
      const installResult = await installMuseScore(input);
      output.installed = installResult.installed;
      output.executablePath = installResult.executablePath;
      output.installMethod = installResult.installMethod;
      output.attempts = installResult.attempts;

      if (!installResult.installed) {
        throw new Error(
          `Failed to install MuseScore automatically. Tried: ${installResult.attempts.join(', ') || 'none'}. ` +
            `Install manually from ${MUSESCORE_DOWNLOAD_URL}`
        );
      }

      if (input.installPlugin) {
        const plugin = await installMcpPlugin(input);
        output.pluginInstalled = plugin.pluginInstalled;
        output.pluginPath = plugin.pluginPath;
      }

      output.message = 'MuseScore installation complete.';
      output.nextSteps = nextSteps();
    } else if (input.action === 'open_app') {
      const result = await openMuseScore(input);
      output.installed = true;
      output.executablePath = result.executablePath;
      output.message = result.message;
    } else if (input.action === 'view_app') {
      handledViewAction = true;
      const view = await viewMuseScore(input);
      output.view = view.view;
      output.streamUpdated = Boolean(view.view);
      output.streamMessage = view.message;
      output.message = view.message || 'MuseScore view captured.';
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  if (!handledViewAction && input.updateLiveStream) {
    try {
      await updateLiveStreamView(input, output);
    } catch (error: any) {
      output.streamUpdated = false;
      output.streamMessage =
        error instanceof Error ? error.message : `Live stream refresh failed: ${String(error)}`;
    }
  }

  console.log(JSON.stringify(output, null, 2));
};

run().catch(error => {
  const output: MuseScoreOutput = {
    success: false,
    action: 'check_install',
    appId: DEFAULT_APP_ID,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
