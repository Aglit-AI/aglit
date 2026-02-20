#!/usr/bin/env -S npx ts-node
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult } from './shared/runtime';

type GimpAction = 'install' | 'status' | 'open_app' | 'setup_mcp';

type GimpOutput = {
  success: boolean;
  action: GimpAction;
  installed?: boolean;
  executablePath?: string;
  pluginInstalled?: boolean;
  pluginPath?: string;
  providerId?: string;
  repoPath?: string;
  message?: string;
  attempts?: string[];
  error?: string;
  details?: Record<string, unknown>;
};

const DEFAULT_REPO_URL = 'https://github.com/maorcc/gimp-mcp.git';
const DEFAULT_APP_ID = 'GIMP.GIMP';

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  return typeof value === 'boolean' ? value : undefined;
};

const normalizeAction = (value: unknown): GimpAction => {
  const action = (parseString(value) || 'status') as GimpAction;
  const allowed: GimpAction[] = ['install', 'status', 'open_app', 'setup_mcp'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }
  return action;
};

const runCommand = (command: string): { ok: boolean; stdout: string; stderr: string } => {
  try {
    const stdout = execSync(command, {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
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

const hasCommand = (command: string): boolean => {
  const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
  return runCommand(probe).ok;
};

const safeWhich = (candidates: string[]): string | undefined => {
  for (const candidate of candidates) {
    if (!hasCommand(candidate)) continue;
    const probe = process.platform === 'win32' ? `where ${candidate}` : `which ${candidate}`;
    const found = runCommand(probe);
    if (!found.ok) continue;
    const line = found.stdout
      .split(/\r?\n/)
      .map(v => v.trim())
      .find(Boolean);
    if (line) return line;
  }
  return undefined;
};

const resolveGimpExecutable = (): string | undefined => {
  const envPath = parseString(process.env.GIMP_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(pf, 'GIMP 3', 'bin', 'gimp-3.0.exe'),
      path.join(pf, 'GIMP 2', 'bin', 'gimp-2.10.exe'),
      path.join(pf, 'GIMP 2', 'bin', 'gimp.exe'),
      path.join(pfx86, 'GIMP 2', 'bin', 'gimp-2.10.exe'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return safeWhich(['gimp-3.0.exe', 'gimp-2.10.exe', 'gimp.exe', 'gimp']);
  }

  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/GIMP.app/Contents/MacOS/gimp',
      '/Applications/GIMP-3.0.app/Contents/MacOS/gimp',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return safeWhich(['gimp-3.0', 'gimp-2.10', 'gimp']);
};

const resolveRepoPath = (raw: Record<string, unknown>): string => {
  const explicit = parseString(raw.repoPath);
  if (explicit) return path.resolve(explicit);
  return path.join(os.homedir(), '.aglit', 'mcp', 'gimp-mcp');
};

const resolvePluginPath = (): string => {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'GIMP', '3.0', 'plug-ins', 'gimp-mcp-plugin', 'gimp-mcp-plugin.py');
  }
  if (process.platform === 'darwin') {
    return path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'GIMP',
      '3.0',
      'plug-ins',
      'gimp-mcp-plugin',
      'gimp-mcp-plugin.py'
    );
  }
  return path.join(
    os.homedir(),
    '.config',
    'GIMP',
    '3.0',
    'plug-ins',
    'gimp-mcp-plugin',
    'gimp-mcp-plugin.py'
  );
};

const installGimpBinary = (): { installed: boolean; attempts: string[] } => {
  const attempts: string[] = [];

  if (resolveGimpExecutable()) {
    return { installed: true, attempts };
  }

  const commands: Array<{ label: string; command: string }> = [];

  if (process.platform === 'win32') {
    if (hasCommand('winget')) {
      commands.push({
        label: 'winget',
        command:
          'winget install --id GIMP.GIMP --exact --accept-source-agreements --accept-package-agreements --silent',
      });
    }
    if (hasCommand('choco')) {
      commands.push({ label: 'choco', command: 'choco install gimp -y' });
    }
  } else if (process.platform === 'darwin') {
    if (hasCommand('brew')) {
      commands.push({ label: 'brew', command: 'brew install --cask gimp' });
    }
  } else {
    if (hasCommand('flatpak')) {
      commands.push({ label: 'flatpak', command: 'flatpak install -y flathub org.gimp.GIMP' });
    }
    if (hasCommand('apt-get')) {
      commands.push({
        label: 'apt',
        command: 'sudo apt-get update && sudo apt-get install -y gimp',
      });
    }
  }

  for (const candidate of commands) {
    attempts.push(candidate.label);
    const result = runCommand(candidate.command);
    if (!result.ok) continue;
    if (resolveGimpExecutable()) {
      return { installed: true, attempts };
    }
  }

  return { installed: false, attempts };
};

const ensureRepo = (repoPath: string, repoUrl: string): { cloned: boolean; updated: boolean } => {
  fs.mkdirSync(path.dirname(repoPath), { recursive: true });

  if (!fs.existsSync(repoPath)) {
    const clone = runCommand(`git clone --depth 1 ${repoUrl} "${repoPath}"`);
    if (!clone.ok) {
      throw new Error(`Failed to clone gimp-mcp: ${clone.stderr || clone.stdout}`);
    }
    return { cloned: true, updated: false };
  }

  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    return { cloned: false, updated: false };
  }

  const pull = runCommand(`git -C "${repoPath}" pull --ff-only`);
  return { cloned: false, updated: pull.ok };
};

const installRepoDeps = (repoPath: string): string => {
  if (hasCommand('uv')) {
    const uvSync = runCommand(`uv sync --directory "${repoPath}"`);
    if (!uvSync.ok) {
      throw new Error(`uv sync failed: ${uvSync.stderr || uvSync.stdout}`);
    }
    return 'uv';
  }

  const pythonPath = safeWhich(
    process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']
  );
  if (!pythonPath) {
    throw new Error('Could not find Python to install gimp-mcp dependencies.');
  }

  const pipInstall = runCommand(`"${pythonPath}" -m pip install -e "${repoPath}"`);
  if (!pipInstall.ok) {
    throw new Error(`pip install failed: ${pipInstall.stderr || pipInstall.stdout}`);
  }
  return `pip:${pythonPath}`;
};

const installPlugin = (repoPath: string): string => {
  const sourcePlugin = path.join(repoPath, 'gimp-mcp-plugin.py');
  if (!fs.existsSync(sourcePlugin)) {
    throw new Error(`Plugin file not found in repo: ${sourcePlugin}`);
  }

  const targetPlugin = resolvePluginPath();
  fs.mkdirSync(path.dirname(targetPlugin), { recursive: true });
  fs.copyFileSync(sourcePlugin, targetPlugin);
  return targetPlugin;
};

const parseToolResult = (raw: unknown): Record<string, any> => {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, any>;
  if (record.result && typeof record.result === 'object') {
    return record.result as Record<string, any>;
  }
  return record;
};

const listMcpProviders = async (): Promise<Array<Record<string, any>>> => {
  const response = await runTool({
    toolName: 'p1_mcp',
    args: { action: 'list' },
    reason: 'custom_gimp status list providers',
  });

  const parsed = parseToolResult(unwrapToolResult(response));
  return Array.isArray(parsed.providers) ? parsed.providers : [];
};

const ensureGimpProvider = async (repoPath: string): Promise<string | undefined> => {
  const existing = await listMcpProviders();
  const match = existing.find(provider => {
    const id = String(provider.id || '').toLowerCase();
    const name = String(provider.name || '').toLowerCase();
    return id.includes('gimp') || name.includes('gimp');
  });

  if (match?.id) {
    return String(match.id);
  }

  const hasUv = hasCommand('uv');
  const cliConfig = hasUv
    ? {
        command: 'uv',
        args: ['run', '--directory', repoPath, 'gimp_mcp_server.py'],
      }
    : {
        command:
          safeWhich(process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) ||
          'python',
        args: [path.join(repoPath, 'gimp_mcp_server.py')],
      };

  const response = await runTool({
    toolName: 'p1_mcp',
    args: {
      action: 'create',
      name: 'GIMP MCP',
      description: 'GIMP MCP server for local image editing',
      connectionType: 'stdio',
      cliConfig,
    },
    reason: 'custom_gimp setup_mcp create provider',
  });

  const parsed = parseToolResult(unwrapToolResult(response));
  const provider =
    parsed.provider && typeof parsed.provider === 'object' ? parsed.provider : undefined;
  const providerId = provider && typeof provider.id === 'string' ? provider.id : undefined;
  return providerId;
};

const openGimpApp = async (executablePath: string): Promise<void> => {
  const child = spawn(executablePath, [], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
};

const run = async () => {
  const rawInput = resolveToolInput();
  const action = normalizeAction(rawInput.action);

  const output: GimpOutput = {
    success: true,
    action,
  };

  try {
    const repoPath = resolveRepoPath(rawInput);
    const repoUrl = parseString(rawInput.repoUrl) || DEFAULT_REPO_URL;

    if (action === 'status') {
      const executablePath = resolveGimpExecutable();
      const pluginPath = resolvePluginPath();
      const providers = await listMcpProviders();
      const gimpProvider = providers.find(provider => {
        const id = String(provider.id || '').toLowerCase();
        const name = String(provider.name || '').toLowerCase();
        return id.includes('gimp') || name.includes('gimp');
      });

      output.installed = Boolean(executablePath);
      output.executablePath = executablePath;
      output.pluginInstalled = fs.existsSync(pluginPath);
      output.pluginPath = pluginPath;
      output.providerId = gimpProvider?.id ? String(gimpProvider.id) : undefined;
      output.repoPath = repoPath;
      output.message = executablePath ? 'GIMP status retrieved.' : 'GIMP is not installed yet.';
      output.details = {
        providerStatus: gimpProvider?.status,
      };
    } else if (action === 'open_app') {
      const executablePath = resolveGimpExecutable();
      if (!executablePath) {
        throw new Error('GIMP is not installed. Run action=install first.');
      }

      await openGimpApp(executablePath);
      output.installed = true;
      output.executablePath = executablePath;
      output.message = 'Opened GIMP application.';
    } else if (action === 'setup_mcp') {
      if (!fs.existsSync(repoPath)) {
        throw new Error(`gimp-mcp repo not found at ${repoPath}. Run action=install first.`);
      }

      const providerId = await ensureGimpProvider(repoPath);
      output.providerId = providerId;
      output.repoPath = repoPath;
      output.message = providerId
        ? `Configured GIMP MCP provider (${providerId}).`
        : 'GIMP MCP provider setup attempted.';
    } else if (action === 'install') {
      const installGimp = parseBoolean(rawInput.installGimp) ?? true;
      const installMcpBundle = parseBoolean(rawInput.installMcpBundle) ?? true;
      const setupMcp = parseBoolean(rawInput.setupMcp) ?? true;

      const attempts: string[] = [];

      if (installGimp) {
        const gimpInstall = installGimpBinary();
        attempts.push(...gimpInstall.attempts);
        output.installed = gimpInstall.installed;
      } else {
        output.installed = Boolean(resolveGimpExecutable());
      }

      output.executablePath = resolveGimpExecutable();

      if (installMcpBundle) {
        const repo = ensureRepo(repoPath, repoUrl);
        const depMethod = installRepoDeps(repoPath);
        const pluginPath = installPlugin(repoPath);

        output.repoPath = repoPath;
        output.pluginInstalled = true;
        output.pluginPath = pluginPath;
        output.details = {
          cloned: repo.cloned,
          updated: repo.updated,
          dependencyInstall: depMethod,
        };
      }

      if (setupMcp) {
        output.providerId = await ensureGimpProvider(repoPath);
      }

      output.attempts = attempts;
      output.message = output.installed
        ? 'GIMP and MCP integration installed.'
        : 'MCP bundle installed, but GIMP binary install did not complete automatically.';
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
  process.exit(output.success ? 0 : 1);
};

run().catch(error => {
  const output: GimpOutput = {
    success: false,
    action: 'status',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
