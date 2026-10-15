#!/usr/bin/env -S npx ts-node
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';
import { runCheckInstallAction } from './actions/check-install';
import { runInstallMusescoreAction } from './actions/install-musescore';
import { runInstallMcpPluginAction } from './actions/install-mcp-plugin';
import { runOpenAppAction } from './actions/open-app';
import { runViewAppAction } from './actions/view-app';
import { runCreateCMajorScaleAction } from './actions/create-c-major-scale';
import { runExportPdfAction } from './actions/export-pdf';
import { runExportAudioAction } from './actions/export-audio';
import { runExportMusicxmlAction } from './actions/export-musicxml';
import { runRenderCMajorScaleAction } from './actions/render-c-major-scale';

type MuseScoreAction =
  | 'check_install'
  | 'install_musescore'
  | 'install_mcp_plugin'
  | 'open_app'
  | 'view_app'
  | 'create_c_major_scale'
  | 'export_pdf'
  | 'export_audio'
  | 'export_musicxml'
  | 'render_c_major_scale';

type MuseScoreInput = {
  action: MuseScoreAction;
  appId?: string;
  filePath?: string;
  inputPath?: string;
  outputDir?: string;
  baseName?: string;
  scorePath?: string;
  outputPath?: string;
  audioFormat?: string;
  bitrateKbps?: number;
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
  scorePath?: string;
  pdfPath?: string;
  audioPath?: string;
  musicXmlPath?: string;
  exported?: boolean;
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
const DEFAULT_OUTPUT_BASENAME = 'c_major_scale';
const DEFAULT_AUDIO_FORMAT = 'mp3';
const DEFAULT_MP3_BITRATE_KBPS = 192;
const EXPORT_TIMEOUT_MS = 60000;
const EXPORT_LOCK_STALE_MS = 20 * 60 * 1000; // 20m
const EXPORT_LOCK_WAIT_MS = 750;

const acquireFileLock = async (
  lockPath: string,
  opts?: { staleMs?: number; waitMs?: number }
): Promise<() => void> => {
  const staleMs = opts?.staleMs ?? EXPORT_LOCK_STALE_MS;
  const waitMs = opts?.waitMs ?? EXPORT_LOCK_WAIT_MS;
  const started = Date.now();
  const info = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });

  while (true) {
    try {
      fs.writeFileSync(lockPath, info, { encoding: 'utf8', flag: 'wx' });
      return () => {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // ignore
        }
      };
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // If it disappeared between checks, retry immediately.
        continue;
      }
      await sleep(waitMs);
      if (Date.now() - started > staleMs) {
        throw new Error(`Timed out waiting for MuseScore export lock: ${lockPath}`);
      }
    }
  }
};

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
    'create_c_major_scale',
    'export_pdf',
    'export_audio',
    'export_musicxml',
    'render_c_major_scale',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const bitrateKbps = parseNumber(raw.bitrateKbps);

  return {
    action,
    appId: parseString(raw.appId),
    filePath: parseString(raw.filePath),
    inputPath: parseString(raw.inputPath),
    outputDir: parseString(raw.outputDir),
    baseName: parseString(raw.baseName),
    scorePath: parseString(raw.scorePath),
    outputPath: parseString(raw.outputPath),
    audioFormat: parseString(raw.audioFormat),
    bitrateKbps:
      bitrateKbps !== undefined ? Math.max(16, Math.min(320, Math.round(bitrateKbps))) : undefined,
    waitMs: waitMs !== undefined ? Math.max(0, Math.min(10000, waitMs)) : DEFAULT_WAIT_MS,
    // Default to false to keep CLI/tool runs from hanging on IPC/view attempts.
    updateLiveStream: parseBoolean(raw.updateLiveStream) ?? false,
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

const defaultOutputDir = (): string => {
  const desktop = path.join(os.homedir(), 'Desktop');
  try {
    if (fs.existsSync(desktop) && fs.statSync(desktop).isDirectory()) {
      return desktop;
    }
  } catch {
    // ignore
  }
  return path.join(os.tmpdir(), 'aglit-musescore');
};

const sanitizeBaseName = (value: string): string => {
  // Prevent path traversal and keep filenames reasonable.
  const trimmed = value.trim();
  const cleaned = trimmed.replace(/[\\/]/g, '_').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : DEFAULT_OUTPUT_BASENAME;
};

const stripExtension = (filePath: string): string => {
  const base = path.basename(filePath);
  const idx = base.lastIndexOf('.');
  return idx > 0 ? base.slice(0, idx) : base;
};

const ensureParentDir = (filePath: string): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
};

const assertFileExists = (filePath: string, label: string): void => {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  if (!fs.statSync(filePath).isFile()) {
    throw new Error(`${label} is not a file: ${filePath}`);
  }
};

const assertCanWriteNewFile = (filePath: string, force: boolean): void => {
  if (fs.existsSync(filePath) && !force) {
    throw new Error(`Output already exists: ${filePath} (set force=true to overwrite)`);
  }
};

const runMuseScoreExport = async (params: {
  executablePath: string;
  inputPath: string;
  outputPath: string;
  force: boolean;
  bitrateKbps?: number;
  timeoutMs?: number;
}): Promise<void> => {
  const timeoutMs = params.timeoutMs ?? EXPORT_TIMEOUT_MS;
  ensureParentDir(params.outputPath);
  assertCanWriteNewFile(params.outputPath, params.force);
  const lockPath = path.join(defaultOutputDir(), 'musescore-export.lock');
  ensureParentDir(lockPath);
  const releaseLock = await acquireFileLock(lockPath);

  try {
    const baseArgs: string[] = [];
    // Prefer converter session type when available to reduce the chance of GUI-mode launches.
    // MuseScore 4 supports this. Some older versions may not; we retry without if needed.
    const converterArgs: string[] = ['--session-type', 'converter'];
    // Use -f to ignore warnings about corrupted scores etc.
    if (params.force) baseArgs.push('-f');

    if (params.outputPath.toLowerCase().endsWith('.mp3')) {
      const bitrate = params.bitrateKbps ?? DEFAULT_MP3_BITRATE_KBPS;
      baseArgs.push('-b', String(bitrate));
    }

    baseArgs.push('-o', params.outputPath);
    baseArgs.push(params.inputPath);

    // Do NOT rely on a wrapper timeout without cleanup: if MuseScore hangs, it can keep running
    // and consume large memory. We kill the process tree on timeout.
    const runOnce = async (
      args: string[]
    ): Promise<{ code: number | null; stdout: string; stderr: string }> => {
      return await new Promise((resolve, reject) => {
        const child = spawn(params.executablePath, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          // Give it its own process group so we can kill the whole tree on POSIX.
          detached: process.platform !== 'win32',
        });

        let stderr = '';
        let stdout = '';
        child.stdout?.on('data', chunk => {
          stdout += chunk.toString('utf8');
        });
        child.stderr?.on('data', chunk => {
          stderr += chunk.toString('utf8');
        });

        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };

        const killTree = () => {
          try {
            if (process.platform === 'win32') {
              // /T kills child processes, /F forces.
              spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
              });
              return;
            }

            if (child.pid) {
              // Kill the entire process group if possible.
              try {
                process.kill(-child.pid, 'SIGKILL');
              } catch {
                try {
                  child.kill('SIGKILL');
                } catch {
                  // ignore
                }
              }
            }
          } catch {
            // ignore
          }
        };

        const timeout = setTimeout(() => {
          killTree();
          settle(() => reject(new Error(`MuseScore export timed out after ${timeoutMs}ms`)));
        }, timeoutMs);

        child.on('error', err => {
          clearTimeout(timeout);
          settle(() => reject(err));
        });
        child.on('close', code => {
          clearTimeout(timeout);
          settle(() => resolve({ code, stdout, stderr }));
        });
      });
    };

    const primaryArgs = [...converterArgs, ...baseArgs];
    const primary = await runOnce(primaryArgs);
    if (primary.code === 0) {
      // success
    } else {
      const combined = `${primary.stderr}\n${primary.stdout}`.toLowerCase();
      const maybeUnknownSessionType =
        combined.includes('session-type') &&
        (combined.includes('unknown option') || combined.includes('unknown command'));
      if (maybeUnknownSessionType) {
        const fallback = await runOnce(baseArgs);
        if (fallback.code !== 0) {
          throw new Error(
            `MuseScore export failed (exit ${fallback.code ?? 'unknown'}).` +
              (fallback.stderr.trim() ? ` stderr: ${fallback.stderr.trim()}` : '') +
              (fallback.stdout.trim() ? ` stdout: ${fallback.stdout.trim()}` : '')
          );
        }
      } else {
        throw new Error(
          `MuseScore export failed (exit ${primary.code ?? 'unknown'}).` +
            (primary.stderr.trim() ? ` stderr: ${primary.stderr.trim()}` : '') +
            (primary.stdout.trim() ? ` stdout: ${primary.stdout.trim()}` : '')
        );
      }
    }
  } finally {
    releaseLock();
  }

  // CLI can exit 0 but still fail to create output in some cases; verify.
  assertFileExists(params.outputPath, 'Export output');
};

const buildCmajorScaleMusicXml = (): string => {
  // Minimal MusicXML (3.1) for C major scale, quarter notes, 4/4, treble clef.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1">
      <part-name>Music</part-name>
    </score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>
`;
};

const createCmajorScale = (input: MuseScoreInput): { scorePath: string } => {
  const outDir = path.resolve(input.outputDir || defaultOutputDir());
  const baseName = sanitizeBaseName(input.baseName || DEFAULT_OUTPUT_BASENAME);
  const scorePath = path.resolve(input.scorePath || path.join(outDir, `${baseName}.musicxml`));

  ensureParentDir(scorePath);
  assertCanWriteNewFile(scorePath, input.force ?? false);
  fs.writeFileSync(scorePath, buildCmajorScaleMusicXml(), 'utf8');
  assertFileExists(scorePath, 'Generated score');

  return { scorePath };
};

const exportMusicXml = async (input: MuseScoreInput): Promise<{ musicXmlPath: string }> => {
  if (!input.inputPath) {
    throw new Error('inputPath is required for export_musicxml');
  }
  const executablePath = resolveMuseScoreExecutable();
  if (!executablePath) {
    throw new Error(
      `MuseScore is not installed. Run action=install_musescore or install manually from ${MUSESCORE_DOWNLOAD_URL}`
    );
  }

  const inputPath = path.resolve(input.inputPath);
  assertFileExists(inputPath, 'inputPath');

  const resolvedOutputPath = (() => {
    const explicit = parseString(input.outputPath);
    if (explicit) {
      const resolved = path.resolve(explicit);
      if (!/\.(musicxml|mxl)$/i.test(resolved)) {
        return `${resolved}.musicxml`;
      }
      return resolved;
    }
    const dir = path.dirname(inputPath);
    const base = stripExtension(inputPath);
    return path.join(dir, `${base}.musicxml`);
  })();

  ensureParentDir(resolvedOutputPath);
  assertCanWriteNewFile(resolvedOutputPath, input.force ?? false);

  await runMuseScoreExport({
    executablePath,
    inputPath,
    outputPath: resolvedOutputPath,
    force: input.force ?? false,
  });

  return { musicXmlPath: resolvedOutputPath };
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
  nextSteps?: string[];
  error?: string;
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
  const nextSteps: string[] = [];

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
    if (commands.length === 0) {
      nextSteps.push('Install winget (Windows Package Manager) by installing "App Installer".');
      nextSteps.push('Then run action=install_musescore again.');
      nextSteps.push(`Or install MuseScore manually from ${MUSESCORE_DOWNLOAD_URL}`);
      return {
        installed: false,
        installMethod: 'no_package_manager',
        attempts,
        nextSteps,
        error:
          'No supported Windows package manager found (winget/choco/scoop). ' +
          'Install winget (recommended) or install MuseScore manually.',
      };
    }
  } else if (process.platform === 'darwin') {
    if (hasCommand('brew')) {
      commands.push({ method: 'brew', command: 'brew install --cask musescore' });
    }
    if (commands.length === 0) {
      nextSteps.push('Install Homebrew (brew) (recommended on macOS).');
      nextSteps.push(
        'Homebrew install command: /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
      );
      nextSteps.push('Then run action=install_musescore again.');
      nextSteps.push(`Or install MuseScore manually from ${MUSESCORE_DOWNLOAD_URL}`);
      return {
        installed: false,
        installMethod: 'no_package_manager',
        attempts,
        nextSteps,
        error:
          'Homebrew (brew) was not found, so this tool cannot auto-install MuseScore on macOS.',
      };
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
    if (commands.length === 0) {
      nextSteps.push(
        'Install a supported package manager (flatpak/apt-get/dnf/pacman) or install MuseScore manually.'
      );
      nextSteps.push(`MuseScore download page: ${MUSESCORE_DOWNLOAD_URL}`);
      return {
        installed: false,
        installMethod: 'no_package_manager',
        attempts,
        nextSteps,
        error:
          'No supported package manager found for Linux auto-install (flatpak/apt-get/dnf/pacman).',
      };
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
    nextSteps:
      nextSteps.length > 0
        ? nextSteps
        : [`Install MuseScore manually from ${MUSESCORE_DOWNLOAD_URL}`],
    error: `Failed to install MuseScore automatically. Tried: ${attempts.join(', ') || 'none'}.`,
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

  const args: string[] = [];
  if (input.filePath) {
    const target = path.resolve(input.filePath);
    assertFileExists(target, 'filePath');
    args.push(target);
  }

  // IMPORTANT: On macOS, spawning the internal `.../Contents/MacOS/mscore` binary directly can
  // create multiple app instances (and balloon memory) when called repeatedly. Prefer `open -a`
  // so LaunchServices reuses the existing app instance.
  const launch = (): void => {
    if (process.platform === 'darwin') {
      const idx = executablePath.indexOf('.app/Contents/');
      const appBundlePath = idx >= 0 ? executablePath.slice(0, idx + 4) : '';
      if (appBundlePath && fs.existsSync(appBundlePath)) {
        const openArgs = ['-a', appBundlePath, ...args];
        const child = spawn('open', openArgs, { detached: true, stdio: 'ignore' });
        child.unref();
        return;
      }
    }

    if (process.platform === 'win32') {
      // Use `start` so Windows uses its normal app activation semantics.
      const startArgs = ['/c', 'start', '""', `"${executablePath}"`, ...args.map(a => `"${a}"`)];
      const child = spawn('cmd', startArgs, { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return;
    }

    const child = spawn(executablePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  };

  launch();

  await sleep(input.waitMs ?? DEFAULT_WAIT_MS);

  return {
    executablePath,
    message: input.filePath
      ? `MuseScore launch requested (opening ${input.filePath}).`
      : 'MuseScore launch requested.',
  };
};

const viewMuseScore = async (
  input: MuseScoreInput
): Promise<{ view?: MuseScoreOutput['view']; message?: string }> => {
  const appId = input.appId || DEFAULT_APP_ID;
  try {
    const response = await withTimeout(
      runTool({
        toolName: 'p1_codex_computer',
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
        `Could not capture MuseScore view via p1_codex_computer (${error?.message || String(error)}). ` +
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

  const exportPdf = async (actionInput: MuseScoreInput): Promise<Record<string, unknown>> => {
    if (!actionInput.inputPath) {
      throw new Error('inputPath is required for export_pdf');
    }
    const inputPath = path.resolve(actionInput.inputPath);
    assertFileExists(inputPath, 'inputPath');
    const executablePath = resolveMuseScoreExecutable();
    if (!executablePath) {
      throw new Error(
        `MuseScore is not installed. Run action=install_musescore or install manually from ${MUSESCORE_DOWNLOAD_URL}`
      );
    }
    const outputPath = path.resolve(
      actionInput.outputPath ||
        path.join(path.dirname(inputPath), `${stripExtension(inputPath)}.pdf`)
    );
    await runMuseScoreExport({
      executablePath,
      inputPath,
      outputPath,
      force: actionInput.force ?? false,
    });
    return {
      installed: true,
      executablePath,
      pdfPath: outputPath,
      exported: true,
      message: `Exported PDF to ${outputPath}`,
    };
  };

  const exportAudio = async (actionInput: MuseScoreInput): Promise<Record<string, unknown>> => {
    if (!actionInput.inputPath) {
      throw new Error('inputPath is required for export_audio');
    }
    const inputPath = path.resolve(actionInput.inputPath);
    assertFileExists(inputPath, 'inputPath');
    const executablePath = resolveMuseScoreExecutable();
    if (!executablePath) {
      throw new Error(
        `MuseScore is not installed. Run action=install_musescore or install manually from ${MUSESCORE_DOWNLOAD_URL}`
      );
    }
    const audioFormat = (actionInput.audioFormat || DEFAULT_AUDIO_FORMAT).toLowerCase();
    const outputPath = path.resolve(
      actionInput.outputPath ||
        path.join(path.dirname(inputPath), `${stripExtension(inputPath)}.${audioFormat}`)
    );
    await runMuseScoreExport({
      executablePath,
      inputPath,
      outputPath,
      force: actionInput.force ?? false,
      bitrateKbps: actionInput.bitrateKbps,
    });
    return {
      installed: true,
      executablePath,
      audioPath: outputPath,
      exported: true,
      message: `Exported audio to ${outputPath}`,
    };
  };

  const exportMusicXmlAction = async (
    actionInput: MuseScoreInput
  ): Promise<Record<string, unknown>> => {
    const result = await exportMusicXml(actionInput);
    return {
      installed: true,
      executablePath: resolveMuseScoreExecutable(),
      musicXmlPath: result.musicXmlPath,
      exported: true,
      message: `Exported MusicXML to ${result.musicXmlPath}`,
    };
  };

  const renderCMajorScale = async (
    actionInput: MuseScoreInput
  ): Promise<Record<string, unknown>> => {
    const executablePath = resolveMuseScoreExecutable();
    if (!executablePath) {
      throw new Error(
        `MuseScore is not installed. Run action=install_musescore or install manually from ${MUSESCORE_DOWNLOAD_URL}`
      );
    }

    const outDir = path.resolve(actionInput.outputDir || defaultOutputDir());
    const baseName = sanitizeBaseName(actionInput.baseName || DEFAULT_OUTPUT_BASENAME);
    const audioFormat = (actionInput.audioFormat || DEFAULT_AUDIO_FORMAT).toLowerCase();
    const scorePath = path.resolve(
      actionInput.scorePath || path.join(outDir, `${baseName}.musicxml`)
    );
    const pdfPath = path.resolve(path.join(outDir, `${baseName}.pdf`));
    const audioPath = path.resolve(path.join(outDir, `${baseName}.${audioFormat}`));

    createCmajorScale({ ...actionInput, outputDir: outDir, baseName, scorePath });
    await runMuseScoreExport({
      executablePath,
      inputPath: scorePath,
      outputPath: pdfPath,
      force: actionInput.force ?? false,
    });
    await runMuseScoreExport({
      executablePath,
      inputPath: scorePath,
      outputPath: audioPath,
      force: actionInput.force ?? false,
      bitrateKbps: actionInput.bitrateKbps,
    });

    return {
      installed: true,
      executablePath,
      scorePath,
      pdfPath,
      audioPath,
      exported: true,
      message: `Rendered C major scale to ${pdfPath} and ${audioPath}`,
    };
  };

  const installMuseScoreAction = async (
    actionInput: MuseScoreInput
  ): Promise<Record<string, unknown>> => {
    const installResult = await installMuseScore(actionInput);
    if (!installResult.installed) {
      throw new Error(
        installResult.error ||
          `Failed to install MuseScore automatically. Tried: ${installResult.attempts.join(', ') || 'none'}. ` +
            `Install manually from ${MUSESCORE_DOWNLOAD_URL}`
      );
    }

    let pluginInstalled: boolean | undefined;
    let pluginPath: string | undefined;
    if (actionInput.installPlugin) {
      const plugin = await installMcpPlugin(actionInput);
      pluginInstalled = plugin.pluginInstalled;
      pluginPath = plugin.pluginPath;
    }

    return {
      installed: installResult.installed,
      executablePath: installResult.executablePath,
      installMethod: installResult.installMethod,
      attempts: installResult.attempts,
      nextSteps: nextSteps(),
      pluginInstalled,
      pluginPath,
      message: 'MuseScore installation complete.',
    };
  };

  const output: MuseScoreOutput = {
    success: true,
    action: input.action,
    appId: input.appId || DEFAULT_APP_ID,
  };

  let handledViewAction = false;

  try {
    if (input.action === 'check_install') {
      const actionOutput = await runCheckInstallAction({ input, checkInstall });
      Object.assign(output, actionOutput);
    } else if (input.action === 'create_c_major_scale') {
      const actionOutput = await runCreateCMajorScaleAction({ input, createCmajorScale });
      Object.assign(output, actionOutput);
    } else if (input.action === 'install_mcp_plugin') {
      const actionOutput = await runInstallMcpPluginAction({ input, installMcpPlugin, nextSteps });
      Object.assign(output, actionOutput);
    } else if (input.action === 'export_pdf') {
      const actionOutput = await runExportPdfAction({ input, exportPdf });
      Object.assign(output, actionOutput);
    } else if (input.action === 'export_audio') {
      const actionOutput = await runExportAudioAction({ input, exportAudio });
      Object.assign(output, actionOutput);
    } else if (input.action === 'export_musicxml') {
      const actionOutput = await runExportMusicxmlAction({ input, exportMusicXmlAction });
      Object.assign(output, actionOutput);
    } else if (input.action === 'render_c_major_scale') {
      const actionOutput = await runRenderCMajorScaleAction({ input, renderCMajorScale });
      Object.assign(output, actionOutput);
    } else if (input.action === 'install_musescore') {
      const actionOutput = await runInstallMusescoreAction({ input, installMuseScoreAction });
      Object.assign(output, actionOutput);
    } else if (input.action === 'open_app') {
      const actionOutput = await runOpenAppAction({ input, openMuseScore });
      Object.assign(output, actionOutput);
    } else if (input.action === 'view_app') {
      const actionOutput = await runViewAppAction({ input, viewMuseScore });
      handledViewAction = actionOutput.handledViewAction === true;
      const rest = { ...actionOutput };
      delete (rest as Record<string, unknown>).handledViewAction;
      Object.assign(output, rest);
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
  process.exit(output.success ? 0 : 1);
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
