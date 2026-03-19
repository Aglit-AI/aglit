import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type CommandResult = {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
};

export type GitHubAuthStatus = {
  cliAvailable: boolean;
  authenticated: boolean;
  username?: string;
  error?: string;
  version?: string;
  install?: GitHubCliInstallResult;
};

export type GitHubDeviceChallenge = {
  deviceCode?: string;
  verificationUrl?: string;
};

export type GitHubOauthLoginAttempt = {
  command: string;
  success: boolean;
  exitCode: number;
  timedOut: boolean;
  deviceChallenge?: GitHubDeviceChallenge;
  error?: string;
};

export type GitHubCliInstallResult = {
  attempted: boolean;
  installed: boolean;
  method?: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  hint?: string;
};

const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const GH_INSTALL_TIMEOUT_MS = 300_000;
const GH_DOWNLOAD_URL = 'https://cli.github.com';
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)$/i;
const VIDEO_FILE_PATTERN = /\.(mp4|mov|webm|m4v|avi|mkv)$/i;
const LOGIN_USER_PATTERN = /logged in to github\.com(?: as)?\s+([a-z0-9-]+)/i;
const PR_URL_PATTERN = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+/i;
const GH_DEVICE_URL_PATTERN = /https:\/\/github\.com\/login\/device[^\s)]*/i;
const ANSI_ESCAPE_REGEX =
  /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

type InstallCandidate = {
  method: string;
  executable: string;
  args: string[];
};

export const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const toStringArray = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map(entry => toNonEmptyString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }

  const single = toNonEmptyString(value);
  return single ? [single] : [];
};

export const toBoolean = (value: unknown, fallback = false): boolean => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }
  return fallback;
};

export const resolveWorkingDirectory = (input: Record<string, unknown>): string => {
  const raw = toNonEmptyString(input.workingDirectory) || process.cwd();
  return path.resolve(raw);
};

export const isImageAssetPath = (filePath: string): boolean => IMAGE_FILE_PATTERN.test(filePath);

export const isVideoAssetPath = (filePath: string): boolean => VIDEO_FILE_PATTERN.test(filePath);

export const buildReleaseAssetUrl = (
  repoUrl: string,
  releaseTag: string,
  fileName: string
): string => {
  const normalizedRepo = repoUrl.replace(/\.git$/i, '').replace(/\/+$/, '');
  return `${normalizedRepo}/releases/download/${encodeURIComponent(releaseTag)}/${encodeURIComponent(fileName)}`;
};

export const parsePrUrl = (stdout: string, stderr: string): string | undefined => {
  const combined = `${stdout}\n${stderr}`;
  const match = combined.match(PR_URL_PATTERN);
  return match ? match[0] : undefined;
};

export const parseGitHubUsername = (stdout: string, stderr: string): string | undefined => {
  const combined = `${stdout}\n${stderr}`;
  const match = combined.match(LOGIN_USER_PATTERN);
  return match?.[1];
};

const stripAnsi = (value: string): string => value.replace(ANSI_ESCAPE_REGEX, '');

export const parseGitHubDeviceChallenge = (
  stdout: string,
  stderr: string
): GitHubDeviceChallenge | undefined => {
  const combined = stripAnsi(`${stdout}\n${stderr}`)
    .replace(/\r/g, '\n')
    .replace(/\u0007/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');

  const verificationUrl = combined.match(GH_DEVICE_URL_PATTERN)?.[0]?.trim();
  const patterns = [
    /one[\s-]?time code[:\s]+([a-z0-9-]{4,})/i,
    /user code[:\s]+([a-z0-9-]{4,})/i,
    /enter (?:one[\s-]?time )?code[:\s]+([a-z0-9-]{4,})/i,
    /code[:\s]+([a-z0-9-]{4,})\s+at\s+https:\/\/github\.com\/login\/device/i,
  ];

  let deviceCode: string | undefined;
  for (const pattern of patterns) {
    const code = combined.match(pattern)?.[1]?.trim();
    if (code) {
      deviceCode = code.toUpperCase();
      break;
    }
  }

  if (!verificationUrl && !deviceCode) {
    return undefined;
  }

  return {
    ...(deviceCode ? { deviceCode } : {}),
    ...(verificationUrl ? { verificationUrl } : {}),
  };
};

export const resolveAssetPaths = (
  pathsInput: string[],
  workingDirectory: string
): { resolved: string[]; missing: string[] } => {
  const resolved: string[] = [];
  const missing: string[] = [];

  for (const candidate of pathsInput) {
    const absolutePath = path.isAbsolute(candidate)
      ? path.normalize(candidate)
      : path.resolve(workingDirectory, candidate);

    if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile()) {
      resolved.push(absolutePath);
      continue;
    }
    missing.push(candidate);
  }

  return {
    resolved: Array.from(new Set(resolved)),
    missing: Array.from(new Set(missing)),
  };
};

export const runCommand = async (
  executable: string,
  args: string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
  }
): Promise<CommandResult> => {
  const cwd = options?.cwd || process.cwd();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const command = [executable, ...args].join(' ');

  return await new Promise(resolve => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let finished = false;
    let timeout: NodeJS.Timeout | null = null;

    const finalize = (result: CommandResult) => {
      if (finished) {
        return;
      }
      finished = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      resolve(result);
    };

    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });

    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });

    child.on('error', error => {
      finalize({
        success: false,
        stdout,
        stderr: `${stderr}${stderr ? '\n' : ''}${error.message}`,
        exitCode: -1,
        command,
      });
    });

    child.on('close', code => {
      const exitCode = typeof code === 'number' ? code : -1;
      finalize({
        success: exitCode === 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode,
        command,
      });
    });

    if (timeoutMs > 0) {
      timeout = setTimeout(() => {
        child.kill('SIGTERM');
        finalize({
          success: false,
          stdout: stdout.trim(),
          stderr:
            `${stderr.trim()}${stderr.trim() ? '\n' : ''}Command timed out after ${timeoutMs}ms`.trim(),
          exitCode: -1,
          command,
        });
      }, timeoutMs);
    }
  });
};

export const runGhCommand = async (
  args: string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
  }
): Promise<CommandResult> => {
  return await runCommand('gh', args, options);
};

const isCommandTimeout = (result: CommandResult): boolean =>
  result.exitCode === -1 && /timed out/i.test(`${result.stderr}\n${result.stdout}`);

export const runGitHubOauthLogin = async (
  workingDirectory: string,
  options?: {
    timeoutMs?: number;
  }
): Promise<GitHubOauthLoginAttempt> => {
  const result = await runGhCommand(
    ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'],
    {
      cwd: workingDirectory,
      timeoutMs: options?.timeoutMs ?? 45_000,
    }
  );
  const deviceChallenge = parseGitHubDeviceChallenge(result.stdout, result.stderr);
  const timedOut = isCommandTimeout(result);

  return {
    command: result.command,
    success: result.success,
    exitCode: result.exitCode,
    timedOut,
    ...(deviceChallenge ? { deviceChallenge } : {}),
    ...(result.success
      ? {}
      : { error: toNonEmptyString(result.stderr) || toNonEmptyString(result.stdout) }),
  };
};

const getGhInstallHint = (): string => {
  if (process.platform === 'darwin') {
    return 'Install GitHub CLI with `brew install gh`.';
  }
  if (process.platform === 'win32') {
    return 'Install GitHub CLI with `winget install --id GitHub.cli -e`.';
  }
  return 'Install GitHub CLI with your package manager (for example `brew install gh` or `apt-get install gh`).';
};

const commandExists = async (commandName: string): Promise<boolean> => {
  if (process.platform === 'win32') {
    const whereResult = await runCommand('where', [`${commandName}.exe`], { timeoutMs: 5_000 });
    return whereResult.success;
  }
  const whichResult = await runCommand('which', [commandName], { timeoutMs: 5_000 });
  return whichResult.success;
};

const getInstallCandidates = (): InstallCandidate[] => {
  if (process.platform === 'darwin') {
    return [{ method: 'homebrew', executable: 'brew', args: ['install', 'gh'] }];
  }
  if (process.platform === 'win32') {
    return [
      {
        method: 'winget',
        executable: 'winget',
        args: [
          'install',
          '--id',
          'GitHub.cli',
          '-e',
          '--source',
          'winget',
          '--accept-package-agreements',
          '--accept-source-agreements',
        ],
      },
      { method: 'chocolatey', executable: 'choco', args: ['install', 'gh', '-y'] },
      { method: 'scoop', executable: 'scoop', args: ['install', 'gh'] },
    ];
  }
  return [
    { method: 'linuxbrew', executable: 'brew', args: ['install', 'gh'] },
    { method: 'apt', executable: 'apt-get', args: ['install', '-y', 'gh'] },
    { method: 'dnf', executable: 'dnf', args: ['install', '-y', 'gh'] },
    { method: 'yum', executable: 'yum', args: ['install', '-y', 'gh'] },
    { method: 'pacman', executable: 'pacman', args: ['-S', '--noconfirm', 'github-cli'] },
    { method: 'apk', executable: 'apk', args: ['add', 'github-cli'] },
    { method: 'zypper', executable: 'zypper', args: ['--non-interactive', 'install', 'gh'] },
  ];
};

export const ensureGitHubCliInstalled = async (
  workingDirectory: string
): Promise<GitHubCliInstallResult> => {
  const versionResult = await runGhCommand(['--version'], {
    cwd: workingDirectory,
    timeoutMs: 15_000,
  });
  if (versionResult.success) {
    return {
      attempted: false,
      installed: true,
      stdout: versionResult.stdout,
    };
  }

  const candidates = getInstallCandidates();
  let attemptedAny = false;
  let lastAttempt: GitHubCliInstallResult | null = null;

  for (const candidate of candidates) {
    const managerAvailable = await commandExists(candidate.executable);
    if (!managerAvailable) {
      continue;
    }

    attemptedAny = true;
    const installResult = await runCommand(candidate.executable, candidate.args, {
      cwd: workingDirectory,
      timeoutMs: GH_INSTALL_TIMEOUT_MS,
    });

    const verifyResult = await runGhCommand(['--version'], {
      cwd: workingDirectory,
      timeoutMs: 20_000,
    });

    if (verifyResult.success) {
      return {
        attempted: true,
        installed: true,
        method: candidate.method,
        command: installResult.command,
        stdout: installResult.stdout,
        stderr: installResult.stderr,
        hint: getGhInstallHint(),
      };
    }

    lastAttempt = {
      attempted: true,
      installed: false,
      method: candidate.method,
      command: installResult.command,
      stdout: installResult.stdout,
      stderr: installResult.stderr || verifyResult.stderr,
      hint: getGhInstallHint(),
    };
  }

  if (!attemptedAny) {
    return {
      attempted: false,
      installed: false,
      hint: `${getGhInstallHint()} Download: ${GH_DOWNLOAD_URL}`,
    };
  }

  return (
    lastAttempt || {
      attempted: true,
      installed: false,
      hint: `${getGhInstallHint()} Download: ${GH_DOWNLOAD_URL}`,
    }
  );
};

export const checkGitHubAuthStatus = async (
  workingDirectory: string,
  options?: {
    autoInstallIfMissing?: boolean;
  }
): Promise<GitHubAuthStatus> => {
  let versionResult = await runGhCommand(['--version'], {
    cwd: workingDirectory,
    timeoutMs: 15_000,
  });
  let installResult: GitHubCliInstallResult | undefined;

  if (!versionResult.success && options?.autoInstallIfMissing === true) {
    installResult = await ensureGitHubCliInstalled(workingDirectory);
    if (installResult.installed) {
      versionResult = await runGhCommand(['--version'], {
        cwd: workingDirectory,
        timeoutMs: 15_000,
      });
    }
  }

  if (!versionResult.success) {
    return {
      cliAvailable: false,
      authenticated: false,
      install: installResult,
      error: installResult?.attempted
        ? `GitHub CLI is not available after install attempts. ${installResult.hint || ''}`.trim()
        : 'GitHub CLI is not available. Install it from https://cli.github.com and run `gh auth login --web`.',
    };
  }

  const authResult = await runGhCommand(['auth', 'status', '--hostname', 'github.com'], {
    cwd: workingDirectory,
    timeoutMs: 20_000,
  });

  const username = parseGitHubUsername(authResult.stdout, authResult.stderr);
  const authenticated = authResult.success && Boolean(username);

  if (authenticated) {
    return {
      cliAvailable: true,
      authenticated: true,
      username,
      version: versionResult.stdout.split('\n')[0],
      install: installResult,
    };
  }

  const authError = toNonEmptyString(authResult.stderr) || toNonEmptyString(authResult.stdout);
  return {
    cliAvailable: true,
    authenticated: false,
    username,
    version: versionResult.stdout.split('\n')[0],
    install: installResult,
    error:
      authError ||
      'GitHub CLI is not authenticated. Run `gh auth login --web` and complete browser authorization.',
  };
};
