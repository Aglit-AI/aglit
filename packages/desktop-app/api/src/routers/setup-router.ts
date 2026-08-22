import { spawn } from 'child_process';
import * as http from 'http';
import { Request, Response, Router } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { ThirdPartyMcpToolsProviderService } from '../services/tool/third-party-mcp-tools-provider-service';
import { ProviderDescriptor, normalizeProviderId } from '../services/tool/tool-provider-types';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { stripAnsi } from '../services/provider/support/ansi-service';
import { isGeminiAccountVerificationPrompt } from '../services/provider/support/gemini-auth-prompt';
import { PathManager } from '../utils/path-manager';
import { buildPathEnv, withWindowsHideSpawn } from '../utils/subprocess';
import { RouteRegistry } from '../utils/route-registry';
import {
  buildProviderLoginLaunchCommand,
  detectShellFlavor,
} from '../services/core/terminal/terminal-shell-command';
import {
  buildDependencyBootstrapScript,
  DEFAULT_BIN_CANDIDATES,
  SYSTEM_DEPENDENCY_DEFINITIONS,
  SystemDependencyDefinition,
} from './setup-bootstrap-script';

export interface SetupRouterConfig {
  enableSetupAPI?: boolean;
}

const CODEX_OAUTH_PORT = 1455;
const CODEX_IPV6_HOST = '::1';
const CODEX_IPV4_HOST = '127.0.0.1';
const CODEX_PROXY_TTL_MS = 10 * 60 * 1000;
const SETUP_AUTH_DEBUG_TTL_MS = 5 * 60 * 1000;
const PROVIDER_OAUTH_CANARY_TIMEOUT_MS = 25_000;
const PROVIDER_OAUTH_CANARY_DEFAULT_PROMPT = 'hi';

function parseOptionalBoolean(value: string | undefined): boolean | null {
  if (value === undefined) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return null;
}

function isStartupBackgroundDependencyInstall(req: Request): boolean {
  const source = typeof req.query.source === 'string' ? req.query.source.trim().toLowerCase() : '';
  const automatic =
    typeof req.query.automatic === 'string' ? req.query.automatic.trim().toLowerCase() : '';
  return source === 'startup' || ['1', 'true', 'yes', 'on'].includes(automatic);
}

function shouldSkipBackgroundDependencyInstall(req: Request): boolean {
  if (!isStartupBackgroundDependencyInstall(req)) {
    return false;
  }
  const explicitInstall = parseOptionalBoolean(process.env.AGLIT_BACKGROUND_DEPENDENCY_INSTALL);
  if (explicitInstall !== null) {
    return !explicitInstall;
  }
  return true;
}

let codexIpv6Proxy: http.Server | null = null;
let codexIpv6ProxyTimer: NodeJS.Timeout | null = null;

const stopCodexIpv6Proxy = (reason?: string) => {
  if (codexIpv6ProxyTimer) {
    clearTimeout(codexIpv6ProxyTimer);
    codexIpv6ProxyTimer = null;
  }
  if (!codexIpv6Proxy) {
    return;
  }
  const server = codexIpv6Proxy;
  codexIpv6Proxy = null;
  try {
    server.close(() => {
      if (reason) {
        console.log(`[Setup] Closed Codex IPv6 OAuth proxy (${reason})`);
      }
    });
  } catch (error) {
    console.warn('[WARN] [Setup] Failed to close Codex IPv6 OAuth proxy:', error);
  }
};

const scheduleCodexIpv6ProxyCleanup = () => {
  if (codexIpv6ProxyTimer) {
    clearTimeout(codexIpv6ProxyTimer);
  }
  codexIpv6ProxyTimer = setTimeout(() => {
    stopCodexIpv6Proxy('timeout');
  }, CODEX_PROXY_TTL_MS);
};

const ensureCodexIpv6Proxy = () => {
  if (process.platform !== 'win32') {
    return;
  }
  if (codexIpv6Proxy) {
    scheduleCodexIpv6ProxyCleanup();
    return;
  }

  const server = http.createServer((req, res) => {
    const proxyRequest = http.request(
      {
        hostname: CODEX_IPV4_HOST,
        port: CODEX_OAUTH_PORT,
        path: req.url,
        method: req.method,
        headers: {
          ...req.headers,
          host: `localhost:${CODEX_OAUTH_PORT}`,
        },
      },
      proxyResponse => {
        res.writeHead(proxyResponse.statusCode || 502, proxyResponse.headers);
        proxyResponse.pipe(res);
      }
    );

    proxyRequest.on('error', error => {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`Codex login server not ready (${error instanceof Error ? error.message : 'error'})`);
    });

    req.pipe(proxyRequest);
  });

  server.on('error', error => {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.warn('[WARN] [Setup] Codex IPv6 OAuth proxy already in use, skipping.');
    } else {
      console.warn('[WARN] [Setup] Codex IPv6 OAuth proxy failed to start:', error);
    }
    codexIpv6Proxy = null;
  });

  server.listen(CODEX_OAUTH_PORT, CODEX_IPV6_HOST, () => {
    server.unref();
    console.log(
      `[Setup] Codex IPv6 OAuth proxy listening on [${CODEX_IPV6_HOST}]:${CODEX_OAUTH_PORT}`
    );
  });

  codexIpv6Proxy = server;
  scheduleCodexIpv6ProxyCleanup();
};

const escapeTerminalChunkForLog = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\u001b/g, '\\u001b')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');

const setupAuthDebugInputWindows = new Map<
  string,
  { providerId: string; mode: string; expiresAtMs: number }
>();

const registerSetupAuthDebugInputWindow = ({
  windowId,
  providerId,
  mode,
}: {
  windowId: string;
  providerId: string;
  mode: string | null;
}) => {
  const expiresAtMs = Date.now() + SETUP_AUTH_DEBUG_TTL_MS;
  setupAuthDebugInputWindows.set(windowId, {
    providerId,
    mode: mode ?? 'login',
    expiresAtMs,
  });
  const timer = setTimeout(() => {
    const current = setupAuthDebugInputWindows.get(windowId);
    if (current && current.expiresAtMs === expiresAtMs) {
      setupAuthDebugInputWindows.delete(windowId);
    }
  }, SETUP_AUTH_DEBUG_TTL_MS + 2500);
  timer.unref?.();
};

const getSetupAuthDebugInputWindow = (windowId: string) => {
  const context = setupAuthDebugInputWindows.get(windowId);
  if (!context) {
    return null;
  }
  if (Date.now() > context.expiresAtMs) {
    setupAuthDebugInputWindows.delete(windowId);
    return null;
  }
  return context;
};

const summarizeSetupTerminalInput = (value: string): string =>
  escapeTerminalChunkForLog(
    value
      .replace(/\u0003/g, '<ctrl-c>')
      .replace(/\r\n/g, '<enter>')
      .replace(/\r/g, '<enter>')
      .replace(/\n/g, '<enter>')
  );

const attachSetupAuthDebugLogger = ({
  terminalService,
  windowId,
  streamId,
  providerId,
  mode,
}: {
  terminalService: TerminalService;
  windowId: string;
  streamId: string;
  providerId: string;
  mode: string | null;
}): (() => void) => {
  let chunkCount = 0;
  let geminiVerificationPromptBuffer = '';
  let geminiVerificationEnterSent = false;
  const isGeminiProvider = providerId === 'google' || providerId === 'gemini';
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';

  const unsubscribe = terminalService.addRawStreamSubscriber(
    windowId,
    chunk => {
      if (!chunk) {
        return;
      }

      chunkCount += 1;
      const plainText = stripAnsi(chunk);
      const payload = {
        providerId,
        mode: mode ?? 'login',
        windowId,
        streamId,
        chunkIndex: chunkCount,
        byteLength: Buffer.byteLength(chunk, 'utf8'),
        plainChunk: escapeTerminalChunkForLog(plainText),
        rawChunk: escapeTerminalChunkForLog(chunk),
      };
      console.info('[Setup][AuthDebug] Raw terminal chunk', payload);

      if (!isGeminiProvider || geminiVerificationEnterSent) {
        return;
      }
      geminiVerificationPromptBuffer = `${geminiVerificationPromptBuffer}\n${plainText}`.slice(
        -8000
      );
      if (!isGeminiAccountVerificationPrompt(geminiVerificationPromptBuffer)) {
        return;
      }

      geminiVerificationEnterSent = true;
      try {
        terminalService.writeToTerminal(windowId, lineBreak);
        console.info('[Setup] Auto-confirmed Gemini account verification prompt in setup login', {
          providerId,
          mode: mode ?? 'login',
          windowId,
          streamId,
        });
      } catch (error) {
        console.warn(
          '[WARN] [Setup] Failed to auto-confirm Gemini account verification prompt:',
          error
        );
      }
    },
    { replayBacklog: true }
  );

  const timeout = setTimeout(() => {
    unsubscribe();
    console.info('[Setup][AuthDebug] Detached raw terminal logger after timeout', {
      providerId,
      mode: mode ?? 'login',
      windowId,
      streamId,
      capturedChunks: chunkCount,
      timeoutMs: SETUP_AUTH_DEBUG_TTL_MS,
    });
  }, SETUP_AUTH_DEBUG_TTL_MS);
  timeout.unref?.();

  console.info('[Setup][AuthDebug] Attached raw terminal logger', {
    providerId,
    mode: mode ?? 'login',
    windowId,
    streamId,
    timeoutMs: SETUP_AUTH_DEBUG_TTL_MS,
  });

  return () => {
    clearTimeout(timeout);
    unsubscribe();
  };
};

const applyProviderAuthEnvironment = (
  providerId: string,
  environmentVars: Record<string, string>
) => {
  if (providerId === 'google' || providerId === 'gemini') {
    const geminiConfigDir = PathManager.getGeminiConfigDir();
    const geminiHomeDir = path.dirname(geminiConfigDir);

    environmentVars.GEMINI_CONFIG_DIR = geminiConfigDir;
    environmentVars.GEMINI_HOST_CONFIG_DIR = geminiConfigDir;
    // Keep Gemini auth defaults pinned to Google OAuth during setup/login flows.
    environmentVars.GEMINI_DEFAULT_AUTH_TYPE = 'oauth-personal';
    // Keep auth material scoped to userData instead of global OS keychain entries.
    environmentVars.GEMINI_FORCE_FILE_STORAGE = 'true';
    environmentVars.HOME = geminiHomeDir;
    environmentVars.GEMINI_CLI_HOME = geminiHomeDir;
    if (process.platform === 'win32') {
      environmentVars.USERPROFILE = geminiHomeDir;
      if (geminiHomeDir.length >= 2 && geminiHomeDir[1] === ':') {
        environmentVars.HOMEDRIVE = geminiHomeDir.slice(0, 2);
        environmentVars.HOMEPATH = geminiHomeDir.slice(2) || '\\';
      }
    }
    return;
  }

  if (providerId === 'anthropic' || providerId === 'claude') {
    const claudeConfigDir = PathManager.getClaudeConfigDir();
    environmentVars.CLAUDE_CONFIG_DIR = claudeConfigDir;
    return;
  }

  if (providerId === 'openai' || providerId === 'codex') {
    const codexHomeDir = PathManager.getCodexHomeDir();
    const codexConfigDir = PathManager.getCodexConfigDir();
    const codexXdgConfigDir = PathManager.getCodexXdgConfigDir();
    const codexXdgHome = path.dirname(codexXdgConfigDir);

    environmentVars.HOME = codexHomeDir;
    environmentVars.CODEX_HOME = codexConfigDir;
    environmentVars.CODEX_HOME_DIR = codexConfigDir;
    environmentVars.XDG_CONFIG_HOME = codexXdgHome;

    if (process.platform === 'win32') {
      environmentVars.USERPROFILE = codexHomeDir;
      if (codexHomeDir.length >= 2 && codexHomeDir[1] === ':') {
        environmentVars.HOMEDRIVE = codexHomeDir.slice(0, 2);
        environmentVars.HOMEPATH = codexHomeDir.slice(2) || '\\';
      }
    }
    return;
  }

  if (providerId === 'qwen') {
    const qwenHomeDir = PathManager.getQwenHomeDir();
    const qwenConfigDir = PathManager.getQwenConfigDir();
    const qwenXdgHome = path.join(qwenHomeDir, '.config');

    environmentVars.HOME = qwenHomeDir;
    environmentVars.QWEN_CONFIG_DIR = qwenConfigDir;
    environmentVars.XDG_CONFIG_HOME = qwenXdgHome;

    if (process.platform === 'win32') {
      environmentVars.USERPROFILE = qwenHomeDir;
      if (qwenHomeDir.length >= 2 && qwenHomeDir[1] === ':') {
        environmentVars.HOMEDRIVE = qwenHomeDir.slice(0, 2);
        environmentVars.HOMEPATH = qwenHomeDir.slice(2) || '\\';
      }
    }
    return;
  }

  if (providerId === 'copilot' || providerId === 'github' || providerId === 'githubcopilot') {
    const copilotConfigDir = PathManager.getCopilotConfigDir();
    environmentVars.COPILOT_HOME = copilotConfigDir;
  }

  if (providerId === 'grok' || providerId === 'xai') {
    const grokHomeDir = PathManager.getGrokHomeDir();
    environmentVars.GROK_HOME = grokHomeDir;
  }
};

const getGeminiConfigDirs = (): string[] => {
  return [path.resolve(PathManager.getGeminiConfigDir())];
};

const clearGeminiReloginArtifacts = () => {
  const authArtifacts = ['oauth_creds.json', 'google_accounts.json'];
  const removedArtifacts: string[] = [];

  for (const configDir of getGeminiConfigDirs()) {
    for (const artifact of authArtifacts) {
      const artifactPath = path.join(configDir, artifact);
      try {
        if (!fs.existsSync(artifactPath)) {
          continue;
        }
        fs.unlinkSync(artifactPath);
        removedArtifacts.push(artifactPath);
      } catch (error) {
        console.warn(`⚠️ [Setup] Failed to clear Gemini relogin artifact ${artifactPath}:`, error);
      }
    }
  }

  if (removedArtifacts.length > 0) {
    console.info('[Setup] Cleared Gemini auth artifacts for relogin', {
      configDirs: getGeminiConfigDirs(),
      removedArtifacts,
    });
  }
};

const ensureGeminiAuthAndUpdateSettings = () => {
  try {
    for (const configDir of getGeminiConfigDirs()) {
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      }

      let changed = false;
      if (settings?.security?.auth?.selectedType !== 'oauth-personal') {
        settings.security = {
          ...(settings.security ?? {}),
          auth: {
            ...(settings.security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        };
        changed = true;
      }

      // Gemini CLI must not self-update from customer machines; we ship the bundled runtime.
      if (settings?.general?.enableAutoUpdate !== false) {
        settings.general = {
          ...(settings.general ?? {}),
          enableAutoUpdate: false,
        };
        changed = true;
      }

      if (settings?.general?.enableAutoUpdateNotification !== false) {
        settings.general = {
          ...(settings.general ?? {}),
          enableAutoUpdateNotification: false,
        };
        changed = true;
      }

      if (changed) {
        fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
      }
    }
  } catch (error) {
    console.warn('⚠️ [Setup] Failed to ensure Gemini auth/update settings:', error);
  }
};

type ProviderOAuthCanaryErrorType =
  | 'ineligible_tier'
  | 'auth_required'
  | 'quota_exceeded'
  | 'timeout'
  | 'provider_error';

interface ProviderOAuthCanaryResult {
  ok: boolean;
  provider: 'gemini';
  message?: string;
  errorType?: ProviderOAuthCanaryErrorType;
  detail?: string;
  verificationUrl?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
}

const buildProviderAuthCanaryEnvironment = (providerId: string): Record<string, string> => {
  const nodeExecutable = PathManager.getNodeExecutablePath();
  const nodeBinaryDir = path.dirname(nodeExecutable);
  const envPath = buildPathEnv(
    [nodeBinaryDir, path.join(PathManager.getUserDataPath(), 'bin')],
    process.env.PATH ?? process.env.Path
  );
  const environmentVars: Record<string, string> = {
    PATH: envPath,
    Path: envPath,
    NODE_NO_WARNINGS: '1',
  };

  try {
    const appInstallPath = PathManager.getAppInstallationPath();
    const nodePathCandidates = [
      path.join(appInstallPath, 'node_modules'),
      path.join(process.cwd(), 'node_modules'),
      ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : []),
    ].filter(candidate => typeof candidate === 'string' && candidate.trim().length > 0);
    const existingEntries = nodePathCandidates.filter(entry => fs.existsSync(entry));
    if (existingEntries.length > 0) {
      environmentVars.NODE_PATH = Array.from(new Set(existingEntries)).join(path.delimiter);
    }
  } catch (error) {
    console.warn('[WARN] [Setup] Failed to resolve NODE_PATH entries for OAuth canary:', error);
  }

  // Keep browser-launch behavior aligned with login-terminal setup.
  if (process.platform === 'darwin') {
    const macOpenBinary = '/usr/bin/open';
    environmentVars.BROWSER = fs.existsSync(macOpenBinary) ? macOpenBinary : 'open';
  }
  if (process.platform === 'win32' && !process.env.HOME && process.env.USERPROFILE) {
    environmentVars.HOME = process.env.USERPROFILE;
  }

  applyProviderAuthEnvironment(providerId, environmentVars);
  return environmentVars;
};

const classifyGeminiOauthCanaryFailure = (
  detail: string,
  timedOut: boolean
): Pick<ProviderOAuthCanaryResult, 'errorType' | 'message'> => {
  if (timedOut) {
    return {
      errorType: 'timeout',
      message:
        'Signed in, but Gemini did not return a response to a quick canary check. Please retry.',
    };
  }

  const lower = detail.toLowerCase();
  if (
    lower.includes('ineligibletiererror') ||
    lower.includes('ineligible tier') ||
    lower.includes('ineligible for code assist') ||
    lower.includes('code assist is not available for your account')
  ) {
    return {
      errorType: 'ineligible_tier',
      message:
        'Signed in, but this Google account is not eligible for Gemini Code Assist. Switch to an eligible account and retry.',
    };
  }

  if (
    lower.includes('login required') ||
    lower.includes('code assist login required') ||
    lower.includes('verify your account to continue') ||
    lower.includes('validationrequirederror') ||
    lower.includes('support.google.com/accounts?p=al_alert') ||
    lower.includes('validation_required') ||
    lower.includes('permission_denied') ||
    lower.includes('status 403') ||
    lower.includes('http 403') ||
    lower.includes('forbidden')
  ) {
    return {
      errorType: 'auth_required',
      message:
        'Signed in, but this Google account still needs verification. Complete Google account verification (support.google.com/accounts?p=al_alert), then retry.',
    };
  }

  if (
    lower.includes('status 429') ||
    lower.includes('http 429') ||
    lower.includes('too many requests') ||
    lower.includes('resource exhausted') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('usage limit')
  ) {
    return {
      errorType: 'quota_exceeded',
      message:
        'Signed in, but Gemini is currently rate limited or out of capacity. Retry shortly or switch models.',
    };
  }

  return {
    errorType: 'provider_error',
    message: 'Signed in, but Gemini failed a quick canary prompt.',
  };
};

const extractGeminiValidationLink = (detail: string): string | null => {
  if (!detail) {
    return null;
  }

  const quotedMatch = detail.match(
    /validationLink:\s*['"](https:\/\/accounts\.google\.com\/signin\/continue[^'"\s]*)['"]/i
  );
  if (quotedMatch?.[1]) {
    return quotedMatch[1];
  }

  const inlineMatch = detail.match(/https:\/\/accounts\.google\.com\/signin\/continue[^\s'"]*/i);
  if (inlineMatch?.[0]) {
    return inlineMatch[0];
  }

  return null;
};

const runGeminiOauthCanary = async (
  promptText: string
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
}> => {
  ensureGeminiAuthAndUpdateSettings();

  const nodeExecutable = PathManager.getNodeExecutablePath();
  const geminiCliPath = PathManager.getGeminiCliPath();
  const env = {
    ...process.env,
    ...buildProviderAuthCanaryEnvironment('gemini'),
  };
  const args = [
    geminiCliPath,
    '--output-format',
    'stream-json',
    '--approval-mode',
    'yolo',
    promptText,
  ];

  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let resolved = false;
    let timedOut = false;
    const child = spawn(
      nodeExecutable,
      args,
      withWindowsHideSpawn({
        cwd: os.homedir(),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    );

    const finalize = (payload: {
      stdout: string;
      stderr: string;
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
    }) => {
      if (resolved) {
        return;
      }
      resolved = true;
      clearTimeout(timeout);
      resolve(payload);
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Best-effort kill
      }
    }, PROVIDER_OAUTH_CANARY_TIMEOUT_MS);
    timeout.unref?.();

    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', error => {
      stderr += `\n${error instanceof Error ? error.stack || error.message : String(error)}`;
      finalize({
        stdout,
        stderr,
        exitCode: 1,
        signal: null,
        timedOut,
      });
    });
    child.on('close', (code, signal) => {
      finalize({
        stdout,
        stderr,
        exitCode: code,
        signal,
        timedOut,
      });
    });
  });
};

// System dependencies management
function resolveInstallerScript(scriptName: string): string | null {
  const resolved = PathManager.getRuntimeScriptPath(scriptName);
  if (resolved) {
    return resolved;
  }
  const candidates = PathManager.getRuntimeScriptCandidates(scriptName);
  console.warn(
    `[WARN] [Setup] Could not find installer script: ${scriptName}`,
    `\n   runtimeCandidates: ${JSON.stringify(candidates)}`
  );
  return null;
}

function resolveBundledNodeExecutable(): string | null {
  try {
    return PathManager.getNodeExecutablePath();
  } catch {
    return null;
  }
}

async function checkSystemDependency(
  id: string,
  checkCommand: string,
  fallbackPaths?: string[] | null
): Promise<boolean> {
  const DEPENDENCY_CHECK_TIMEOUT_MS = 2500;
  const strictLocalDependencyIds = new Set(['cloudflared', 'ffmpeg']);

  if (
    strictLocalDependencyIds.has(id) &&
    Array.isArray(fallbackPaths) &&
    fallbackPaths.length > 0
  ) {
    for (const candidate of fallbackPaths) {
      if (!candidate) {
        continue;
      }
      try {
        const stats = fs.statSync(candidate);
        if (!stats.isFile() && !stats.isSymbolicLink()) {
          continue;
        }
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        // Ignore missing candidate path and continue checking
      }
    }
    return false;
  }

  const additionalPaths = new Set<string>();
  const appendPath = (candidate?: string | null) => {
    if (candidate && candidate.trim()) {
      additionalPaths.add(candidate.trim());
    }
  };

  DEFAULT_BIN_CANDIDATES.forEach(candidate => appendPath(candidate));

  try {
    const nodeRuntimeDir = path.dirname(PathManager.getNodeExecutablePath());
    appendPath(nodeRuntimeDir);
  } catch (error) {
    console.warn(
      `[WARN] [Setup] Failed to resolve Node runtime path for dependency check (${id}):`,
      error
    );
  }

  const mergedPath = buildPathEnv(
    Array.from(additionalPaths),
    process.env.PATH ?? process.env.Path
  );

  const commandSucceeded = await new Promise<boolean>(resolve => {
    const child = spawn(
      'sh',
      ['-c', checkCommand],
      withWindowsHideSpawn({
        stdio: 'ignore',
        env: {
          ...process.env,
          PATH: mergedPath,
          Path: mergedPath,
        },
      })
    );
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(value);
    };
    const timeout = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore child kill failures during dependency probe timeout cleanup.
      }
      console.warn(
        `[WARN] [Setup] Dependency check timed out after ${DEPENDENCY_CHECK_TIMEOUT_MS}ms for ${id}: ${checkCommand}`
      );
      finish(false);
    }, DEPENDENCY_CHECK_TIMEOUT_MS);
    child.on('close', code => {
      finish(code === 0);
    });
    child.on('error', () => {
      finish(false);
    });
  });

  if (commandSucceeded) {
    return true;
  }

  if (Array.isArray(fallbackPaths) && fallbackPaths.length > 0) {
    for (const candidate of fallbackPaths) {
      if (!candidate) {
        continue;
      }
      try {
        const stats = fs.statSync(candidate);
        if (!stats.isFile() && !stats.isSymbolicLink()) {
          continue;
        }
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        // Ignore missing candidate path and continue checking
      }
    }
  }

  return false;
}

interface SystemDependency extends SystemDependencyDefinition {
  isInstalled: boolean;
  installerAvailable: boolean;
}

async function getSystemDependenciesStatus(): Promise<SystemDependency[]> {
  const results = await Promise.allSettled(
    SYSTEM_DEPENDENCY_DEFINITIONS.map(async dep => {
      const { fallbackPaths, ...rest } = dep;
      const isInstalled = await checkSystemDependency(dep.id, dep.checkCommand, fallbackPaths);
      const installerAvailable =
        dep.installerScript != null && resolveInstallerScript(dep.installerScript) !== null;

      return {
        ...rest,
        isInstalled,
        installerAvailable,
      };
    })
  );

  return results.map(result => {
    if (result.status === 'fulfilled') {
      return result.value;
    } else {
      return {
        id: 'unknown',
        name: 'Unknown dependency',
        description: 'Failed to evaluate dependency status.',
        checkCommand: '',
        installerScript: null,
        isInstalled: false,
        installerAvailable: false,
        required: false,
      };
    }
  });
}

function ensureBootstrapScript(): string {
  const userDataPath = PathManager.getUserDataPath();
  const setupDir = path.join(userDataPath, 'setup');
  if (!fs.existsSync(setupDir)) {
    fs.mkdirSync(setupDir, { recursive: true });
  }

  const scriptPath = path.join(setupDir, 'bootstrap-deps.sh');
  let nodeExecutable: string | null = null;
  try {
    nodeExecutable = PathManager.getNodeExecutablePath();
  } catch (error) {
    console.warn('[WARN] [Setup] Failed to resolve bundled node executable:', error);
  }

  const scriptContent = buildDependencyBootstrapScript({
    nodeExecutable,
    bundledNodeExecutable: resolveBundledNodeExecutable(),
    pythonInstaller: resolveInstallerScript('install-python.js'),
    playwrightInstaller: resolveInstallerScript('install-playwright-browsers.js'),
    piperInstaller: resolveInstallerScript('setup-python-deps.js'),
    podmanInstaller: resolveInstallerScript('install-podman.js'),
    cloudflaredInstaller: resolveInstallerScript('install-cloudflared.js'),
    ffmpegInstaller: resolveInstallerScript('install-ffmpeg.js'),
    runtimeInstaller: null,
  });

  try {
    fs.writeFileSync(scriptPath, scriptContent, { mode: 0o755 });
  } catch (error) {
    console.error('[ERROR] [Setup] Failed to write dependency bootstrap script:', error);
    throw error;
  }

  try {
    fs.chmodSync(scriptPath, 0o755);
  } catch {}
  return scriptPath;
}

async function startSetupTerminalSession(params: {
  terminalService?: TerminalService;
  command?: string;
  workingDirectory?: string;
  environment?: Record<string, string>;
  prefaceLines?: string[];
  shellBinary?: string;
  shellArgs?: string[];
}): Promise<{ sessionId: string; windowId: string; streamId: string }> {
  const { command, workingDirectory, environment, prefaceLines, shellBinary, shellArgs } = params;
  let activeTerminalService = params.terminalService;
  if (!activeTerminalService) {
    try {
      activeTerminalService = container.resolve<TerminalService>('TerminalService');
    } catch {
      activeTerminalService = container.resolve(TerminalService);
    }
  }
  if (!activeTerminalService) throw new Error('Terminal service not available');

  const cwd = workingDirectory?.trim() || os.homedir();
  const basePath = buildPathEnv(
    [],
    environment?.PATH ?? environment?.Path ?? process.env.PATH ?? process.env.Path
  );
  const env: Record<string, string> = { ...environment, PATH: basePath, Path: basePath };
  if (process.platform === 'win32') {
    // Setup/login terminals should ignore inherited BROWSER values on Windows.
    // A stale BROWSER env var can block provider CLIs from opening OAuth in the default browser.
    env.AGLIT_UNSET_BROWSER = '1';
  }
  const { windowId, streamId } = activeTerminalService.createStandaloneTerminal({
    command,
    workingDirectory: cwd,
    environment: env,
    shellBinary,
    shellArgs,
  });

  if (Array.isArray(prefaceLines) && prefaceLines.length > 0) {
    const hereDoc = [
      "cat <<'__AGLIT_SETUP_PREFACE__'",
      ...prefaceLines,
      '__AGLIT_SETUP_PREFACE__',
    ].join('\n');
    try {
      activeTerminalService.writeToTerminal(windowId, `${hereDoc}\n`);
    } catch {}
  }
  return { sessionId: windowId, windowId, streamId };
}

export function createSetupRouter(_config: SetupRouterConfig = {}): Router {
  const router = Router();
  const routeRegistry = RouteRegistry.getInstance();

  let toolsProviderService: ToolsProviderService;
  let thirdPartyService: ThirdPartyMcpToolsProviderService;
  let terminalService: TerminalService | undefined;

  const ensureTerminalService = (): TerminalService => {
    if (!terminalService) {
      try {
        terminalService = container.resolve<TerminalService>('TerminalService');
      } catch {
        terminalService = container.resolve(TerminalService);
      }
    }
    return terminalService!;
  };

  const getTerminalServiceOrRespond = (res: Response): TerminalService | null => {
    try {
      return ensureTerminalService();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: 'Terminal service not available' });
      }
      return null;
    }
  };

  const registerRoute = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    pathSegment: string,
    handler: (req: Request, res: Response) => Promise<any>
  ) => {
    const normalized =
      pathSegment === '/' ? '' : pathSegment.startsWith('/') ? pathSegment : `/${pathSegment}`;
    const prefixes = ['/system/setup', '/setup'];

    for (const prefix of prefixes) {
      const fullPath = `${prefix}${normalized}`;
      routeRegistry.register(method, fullPath, {
        path: fullPath,
        method,
        handler,
      });
    }
  };

  router.use((_, res, next) => {
    try {
      if (!toolsProviderService) {
        toolsProviderService = container.resolve(ToolsProviderService);
      }
      if (!thirdPartyService) {
        thirdPartyService = container.resolve(ThirdPartyMcpToolsProviderService);
      }
      ensureTerminalService();
      next();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      res.status(500).json({ success: false, error: 'Setup service not available' });
    }
  });

  // System dependencies routes
  const getDependenciesHandler = async (_req: Request, res: Response) => {
    try {
      const dependencies = await getSystemDependenciesStatus();
      const installedCount = dependencies.filter(d => d.isInstalled).length;
      const requiredCount = dependencies.filter(d => d.required).length;
      const requiredInstalledCount = dependencies.filter(d => d.required && d.isInstalled).length;

      res.json({
        success: true,
        data: {
          dependencies,
          summary: {
            total: dependencies.length,
            installed: installedCount,
            required: requiredCount,
            requiredInstalled: requiredInstalledCount,
            allRequiredInstalled: requiredInstalledCount === requiredCount,
          },
        },
      });
    } catch (error) {
      console.error('Failed to get system dependencies status:', error);
      res.status(500).json({ success: false, error: 'Failed to check system dependencies' });
    }
  };
  router.get('/dependencies', getDependenciesHandler);
  registerRoute('GET', '/dependencies', getDependenciesHandler);

  const installDependencyHandler = async (req: Request, res: Response) => {
    try {
      const { dependencyId } = req.params;
      const dependencies = await getSystemDependenciesStatus();
      const dependency = dependencies.find(d => d.id === dependencyId);

      if (!dependency) {
        res.status(404).json({ success: false, error: `Dependency '${dependencyId}' not found` });
        return;
      }

      if (!dependency.installerScript) {
        res.status(400).json({
          success: false,
          error: `Automatic installer not available for '${dependencyId}'. Please follow manual instructions.`,
        });
        return;
      }

      if (!dependency.installerAvailable) {
        res.status(400).json({
          success: false,
          error: `Installer for '${dependencyId}' is not available`,
        });
        return;
      }

      const installerPath = resolveInstallerScript(dependency.installerScript);
      if (!installerPath) {
        res.status(500).json({
          success: false,
          error: `Installer script not found for '${dependencyId}'`,
        });
        return;
      }

      // Run installer in background
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const child = spawn(
        nodeExecutable,
        [installerPath],
        withWindowsHideSpawn({ stdio: 'pipe', detached: false })
      );
      let errorOutput = '';
      child.stderr?.on('data', data => {
        errorOutput += data.toString();
      });
      child.on('close', async code => {
        if (code !== 0) {
          console.error(`[ERROR] ${dependency.name} installation failed:`, errorOutput);
        }
      });

      // Don't wait for completion, return immediately
      res.json({
        success: true,
        data: {
          message: `Installation of ${dependency.name} started`,
          dependencyId,
          installerPath,
        },
      });
    } catch (error) {
      console.error(`Failed to install dependency ${req.params.dependencyId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to start installation' });
    }
  };
  router.post('/dependencies/:dependencyId/install', installDependencyHandler);
  registerRoute('POST', '/dependencies/:dependencyId/install', installDependencyHandler);

  const runBootstrapHandler = async (_req: Request, res: Response) => {
    try {
      const scriptPath = ensureBootstrapScript();
      const bootstrapPath = buildPathEnv(
        [
          path.join(PathManager.getUserDataPath(), 'bin'),
          path.dirname(PathManager.getNodeExecutablePath()),
        ],
        process.env.PATH ?? process.env.Path
      );
      const { sessionId, windowId, streamId } = await startSetupTerminalSession({
        terminalService,
        command: `bash "${scriptPath}"`,
        workingDirectory: path.dirname(scriptPath),
        environment: {
          PATH: bootstrapPath,
          Path: bootstrapPath,
        },
        prefaceLines: [],
      });

      res.json({
        success: true,
        data: {
          sessionId,
          windowId,
          streamId,
          scriptPath,
        },
      });
    } catch (error) {
      console.error('[ERROR] [Setup] Failed to launch dependency bootstrap:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run dependency bootstrap',
      });
    }
  };
  router.post('/dependencies/bootstrap', runBootstrapHandler);
  registerRoute('POST', '/dependencies/bootstrap', runBootstrapHandler);

  // Background installer state tracking
  interface BackgroundInstallState {
    installId: string;
    status: 'running' | 'completed' | 'failed';
    startedAt: Date;
    completedAt?: Date;
    dependencies: {
      id: string;
      name: string;
      status: 'pending' | 'installing' | 'installed' | 'failed' | 'skipped';
      error?: string;
    }[];
    currentDependency?: string;
    error?: string;
  }
  const backgroundInstalls = new Map<string, BackgroundInstallState>();

  // Background install all dependencies (non-blocking)
  const installAllBackgroundHandler = async (req: Request, res: Response) => {
    try {
      if (shouldSkipBackgroundDependencyInstall(req)) {
        res.json({
          success: true,
          data: {
            installId: null,
            message: 'Startup dependency installation is disabled for this managed runtime',
            alreadyInstalled: false,
            skipped: true,
          },
        });
        return;
      }

      const installId = `install-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const dependencies = await getSystemDependenciesStatus();
      const missingDeps = dependencies.filter(d => !d.isInstalled && d.installerScript);

      if (missingDeps.length === 0) {
        res.json({
          success: true,
          data: {
            installId: null,
            message: 'All dependencies are already installed',
            alreadyInstalled: true,
          },
        });
        return;
      }

      // Initialize state
      const state: BackgroundInstallState = {
        installId,
        status: 'running',
        startedAt: new Date(),
        dependencies: missingDeps.map(d => ({
          id: d.id,
          name: d.name,
          status: 'pending' as const,
        })),
      };
      backgroundInstalls.set(installId, state);

      // Return immediately with install ID
      res.json({
        success: true,
        data: {
          installId,
          message: 'Background installation started',
          dependencies: state.dependencies.map(d => ({ id: d.id, name: d.name })),
        },
      });

      // Run installations in background (sequentially to avoid password prompt conflicts)
      (async () => {
        const nodeExecutable = PathManager.getNodeExecutablePath();

        for (const dep of missingDeps) {
          const depState = state.dependencies.find(d => d.id === dep.id);
          if (!depState) continue;

          state.currentDependency = dep.id;
          depState.status = 'installing';

          const installerPath = resolveInstallerScript(dep.installerScript!);
          if (!installerPath) {
            depState.status = 'failed';
            depState.error = 'Installer script not found';
            continue;
          }

          try {
            await new Promise<void>((resolve, reject) => {
              const installPath = buildPathEnv([
                path.join(PathManager.getUserDataPath(), 'bin'),
                path.dirname(nodeExecutable),
              ]);
              const child = spawn(
                nodeExecutable,
                [installerPath],
                withWindowsHideSpawn({
                  stdio: 'pipe',
                  detached: false,
                  env: {
                    ...process.env,
                    PATH: installPath,
                    Path: installPath,
                  },
                })
              );

              let errorOutput = '';
              child.stderr?.on('data', data => {
                errorOutput += data.toString();
              });

              child.on('close', code => {
                if (code === 0) {
                  resolve();
                } else {
                  reject(new Error(errorOutput || `Exit code ${code}`));
                }
              });

              child.on('error', reject);
            });

            depState.status = 'installed';
          } catch (error) {
            depState.status = 'failed';
            depState.error = error instanceof Error ? error.message : 'Installation failed';
            console.error(`[ERROR] [Setup] Background install of ${dep.name} failed:`, error);
          }
        }

        state.status = state.dependencies.some(d => d.status === 'failed') ? 'failed' : 'completed';
        state.completedAt = new Date();
        state.currentDependency = undefined;

        // Clean up old installs after 10 minutes
        setTimeout(
          () => {
            backgroundInstalls.delete(installId);
          },
          10 * 60 * 1000
        );
      })();
    } catch (error) {
      console.error('[ERROR] [Setup] Failed to start background installation:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start background installation',
      });
    }
  };
  router.post('/dependencies/install-all', installAllBackgroundHandler);
  registerRoute('POST', '/dependencies/install-all', installAllBackgroundHandler);

  // Check background install status
  const getInstallStatusHandler = async (req: Request, res: Response) => {
    const { installId } = req.params;
    const state = backgroundInstalls.get(installId);

    if (!state) {
      res.status(404).json({
        success: false,
        error: 'Install session not found or expired',
      });
      return;
    }

    res.json({
      success: true,
      data: {
        ...state,
        startedAt: state.startedAt.toISOString(),
        completedAt: state.completedAt?.toISOString(),
      },
    });
  };
  router.get('/dependencies/install-status/:installId', getInstallStatusHandler);
  registerRoute('GET', '/dependencies/install-status/:installId', getInstallStatusHandler);

  const createTerminalHandler = async (req: Request, res: Response) => {
    try {
      const command =
        typeof req.body?.command === 'string' && req.body.command.trim().length > 0
          ? req.body.command
          : undefined;
      const workingDirectory =
        typeof req.body?.cwd === 'string' && req.body.cwd.trim().length > 0
          ? req.body.cwd
          : undefined;
      let environment: Record<string, string> | undefined;
      if (req.body?.environment && typeof req.body.environment === 'object') {
        const entries = Object.entries(req.body.environment)
          .filter(([, value]) => typeof value === 'string')
          .map(([key, value]) => [key, String(value)] as [string, string]);
        if (entries.length > 0) {
          environment = Object.fromEntries(entries);
        }
      }

      const { sessionId, windowId, streamId } = await startSetupTerminalSession({
        terminalService,
        command,
        workingDirectory,
        environment,
      });

      res.json({
        success: true,
        data: {
          sessionId,
          windowId,
          streamId,
        },
      });
    } catch (error) {
      console.error('[ERROR] [Setup] Failed to create setup terminal session:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create setup terminal session',
      });
    }
  };
  router.post('/terminal', createTerminalHandler);
  registerRoute('POST', '/terminal', createTerminalHandler);

  // SSE stream endpoint for standalone terminals
  const terminalStreamHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    if (!windowId) {
      res.status(400).json({ error: 'windowId is required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

    // Subscribe to terminal output
    const encodeChunk = (value: string): string => Buffer.from(value, 'utf8').toString('base64');

    let rawSequence = 0;
    const unsubscribe = activeTerminalService.addRawStreamSubscriber(
      windowId,
      chunk => {
        try {
          const data = chunk && chunk.length > 0 ? encodeChunk(chunk) : '';
          rawSequence += 1;
          res.write(
            `data: ${JSON.stringify({
              type: 'data',
              data,
              encoding: 'base64',
              sequence: rawSequence,
            })}\n\n`
          );
        } catch (error) {
          console.warn(`[WARN] [Setup] Failed to write terminal chunk to SSE stream:`, error);
        }
      },
      { replayBacklog: true }
    );

    // Handle client disconnect
    req.on('close', () => unsubscribe());

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: 'connected', windowId })}\n\n`);
  };
  router.get('/terminal/:windowId/stream', terminalStreamHandler);
  registerRoute('GET', '/terminal/:windowId/stream', terminalStreamHandler);

  const getTerminalHistoryHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    if (!windowId) {
      res.status(400).json({ success: false, error: 'windowId is required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    try {
      const parsePositiveIntQuery = (value: unknown, max: number): number | undefined => {
        if (typeof value !== 'string') {
          return undefined;
        }
        const parsed = Number.parseInt(value, 10);
        return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, max) : undefined;
      };
      const record = await activeTerminalService.getTerminalHistoryRecord(
        windowId,
        typeof req.query.sessionId === 'string' ? req.query.sessionId : windowId,
        undefined,
        {
          tailBytes: parsePositiveIntQuery(req.query.tailBytes, 2_000_000),
          maxLines: parsePositiveIntQuery(req.query.maxLines, 20_000),
        }
      );
      res.json({ success: true, data: record });
    } catch (error) {
      console.error('[ERROR] [Setup] Failed to load terminal history:', error);
      res.status(500).json({ success: false, error: 'Failed to load terminal history' });
    }
  };
  router.get('/terminal/:windowId/history', getTerminalHistoryHandler);
  registerRoute('GET', '/terminal/:windowId/history', getTerminalHistoryHandler);

  // Terminal input endpoint
  const terminalInputHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    const { data } = req.body;

    if (!windowId || typeof data !== 'string') {
      res.status(400).json({ error: 'windowId and data are required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    const authDebugInputContext = getSetupAuthDebugInputWindow(windowId);
    try {
      if (authDebugInputContext) {
        console.info('[Setup][AuthDebug] Terminal input write', {
          providerId: authDebugInputContext.providerId,
          mode: authDebugInputContext.mode,
          windowId,
          byteLength: Buffer.byteLength(data, 'utf8'),
          input: summarizeSetupTerminalInput(data),
        });
      }
      await activeTerminalService.writeToTerminal(windowId, data);
      res.json({ success: true });
    } catch (error) {
      console.error(`[ERROR] [Setup] Failed to send input to terminal ${windowId}:`, error);
      res.status(500).json({ error: 'Failed to send input' });
    }
  };
  router.post('/terminal/:windowId/input', terminalInputHandler);
  registerRoute('POST', '/terminal/:windowId/input', terminalInputHandler);

  // Terminal resize endpoint
  const terminalResizeHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    const { cols, rows } = req.body;

    if (!windowId || typeof cols !== 'number' || typeof rows !== 'number') {
      res.status(400).json({ error: 'windowId, cols, and rows are required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    try {
      const session = activeTerminalService.getSession(windowId);
      if (session?.pty) {
        session.pty.resize(cols, rows);
      }
      res.json({ success: true });
    } catch (error) {
      console.error(`[ERROR] [Setup] Failed to resize terminal ${windowId}:`, error);
      res.status(500).json({ error: 'Failed to resize terminal' });
    }
  };
  router.post('/terminal/:windowId/resize', terminalResizeHandler);
  registerRoute('POST', '/terminal/:windowId/resize', terminalResizeHandler);

  const launchProviderLoginHandler = async (req: Request, res: Response) => {
    try {
      const activeTerminalService = getTerminalServiceOrRespond(res);
      if (!activeTerminalService) {
        console.warn('[Setup] Provider login requested but terminal service unavailable');
        return;
      }

      const providerId = normalizeProviderId(req.params.providerId);
      if (!providerId) {
        res.status(400).json({ success: false, error: 'Invalid provider id' });
        return;
      }
      const requestedMode =
        typeof req.body?.mode === 'string' &&
        (req.body.mode === 'login' || req.body.mode === 'relogin')
          ? (req.body.mode as 'login' | 'relogin')
          : null;
      console.info('[Setup] Provider login requested', {
        providerId,
        requestedMode,
      });

      const nodeExecutable = PathManager.getNodeExecutablePath();
      const nodeBinaryDir = path.dirname(nodeExecutable);
      const wrapWithNode = (cliPath: string): string[] => [nodeExecutable, cliPath];

      let commandTokens: string[];
      const extraPathDir: string | null = null;
      let directShellBinary: string | null = null;
      let directShellArgs: string[] = [];

      const testCliPathRaw =
        typeof req.body?.testCliPath === 'string' ? req.body.testCliPath.trim() : '';
      const allowTestCliPath = process.env.NODE_ENV !== 'production';

      if (allowTestCliPath && testCliPathRaw.length > 0) {
        const resolvedTestPath = path.resolve(testCliPathRaw);
        if (!fs.existsSync(resolvedTestPath)) {
          res.status(400).json({
            success: false,
            error: `Test CLI path not found: ${resolvedTestPath}`,
          });
          return;
        }
        commandTokens = wrapWithNode(resolvedTestPath);
        directShellBinary = nodeExecutable;
        directShellArgs = [resolvedTestPath];
      } else if (providerId === 'anthropic' || providerId === 'claude') {
        const cliPath = PathManager.getClaudeCliPath();
        commandTokens = wrapWithNode(cliPath);
        directShellBinary = nodeExecutable;
        directShellArgs = [cliPath];
      } else if (providerId === 'openai' || providerId === 'codex') {
        const cliPath = PathManager.getCodexCliPath();
        if (!fs.existsSync(cliPath)) {
          throw new Error(`Codex CLI executable not found: ${cliPath}`);
        }
        commandTokens = wrapWithNode(cliPath);
        directShellBinary = nodeExecutable;
        directShellArgs = [cliPath];
      } else if (providerId === 'google' || providerId === 'gemini') {
        ensureGeminiAuthAndUpdateSettings();
        const cliPath = PathManager.getGeminiCliPath();
        commandTokens = wrapWithNode(cliPath);
        directShellBinary = nodeExecutable;
        directShellArgs = [cliPath];
      } else if (providerId === 'qwen') {
        const cliPath = PathManager.getQwenCliPath();
        commandTokens = wrapWithNode(cliPath);
        directShellBinary = nodeExecutable;
        directShellArgs = [cliPath];
      } else if (providerId === 'grok' || providerId === 'xai') {
        const cliPath = PathManager.getGrokCliPath();
        commandTokens = [cliPath];
        directShellBinary = cliPath;
        directShellArgs = [];
      } else if (
        providerId === 'copilot' ||
        providerId === 'github' ||
        providerId === 'githubcopilot'
      ) {
        const cliPath = PathManager.getCopilotCliPath();
        const copilotConfigDir = PathManager.getCopilotConfigDir();
        commandTokens = wrapWithNode(cliPath);
        commandTokens.push('--config-dir', copilotConfigDir);
        directShellBinary = nodeExecutable;
        directShellArgs = [cliPath, '--config-dir', copilotConfigDir];
      } else {
        res.status(400).json({
          success: false,
          error: `Provider '${providerId}' is not supported by the setup helper`,
        });
        return;
      }

      if ((providerId === 'google' || providerId === 'gemini') && requestedMode === 'relogin') {
        clearGeminiReloginArtifacts();
      }

      const pathEntries = [nodeBinaryDir, path.join(PathManager.getUserDataPath(), 'bin')];
      if (extraPathDir) {
        pathEntries.unshift(extraPathDir);
      }
      const envPath = buildPathEnv(pathEntries, process.env.PATH ?? process.env.Path);

      const nodePathEntries = new Set<string>();
      const addNodePath = (candidate?: string | null) => {
        if (!candidate) {
          return;
        }
        const trimmed = candidate.trim();
        if (!trimmed) {
          return;
        }
        if (fs.existsSync(trimmed)) {
          nodePathEntries.add(trimmed);
        }
      };

      try {
        const appInstallPath = PathManager.getAppInstallationPath();
        addNodePath(path.join(appInstallPath, 'node_modules'));
      } catch (error) {
        console.warn(
          '[WARN] [Setup] Failed to resolve app installation path for NODE_PATH:',
          error
        );
      }

      addNodePath(path.join(process.cwd(), 'node_modules'));
      if (process.env.NODE_PATH) {
        process.env.NODE_PATH.split(path.delimiter)
          .filter(Boolean)
          .forEach(entry => addNodePath(entry));
      }

      const environmentVars: Record<string, string> = {
        PATH: envPath,
        Path: envPath,
      };
      // Force the `open` npm package to use the system browser on macOS.
      // Without this, OAuth flows may spawn new Electron windows instead.
      // On Windows, do NOT set BROWSER â€” an empty BROWSER env var breaks the
      // `open` package and prevents the OAuth browser from launching.
      if (process.platform === 'darwin') {
        const macOpenBinary = '/usr/bin/open';
        environmentVars.BROWSER = fs.existsSync(macOpenBinary) ? macOpenBinary : 'open';
      }
      if (nodePathEntries.size > 0) {
        environmentVars.NODE_PATH = Array.from(nodePathEntries).join(path.delimiter);
      }
      // On Windows, ensure HOME is set for CLIs that expect it. Node.js doesn't
      // always set HOME on Windows, so fall back to USERPROFILE.
      if (process.platform === 'win32') {
        if (!process.env.HOME && process.env.USERPROFILE) {
          environmentVars.HOME = process.env.USERPROFILE;
        }
      }
      applyProviderAuthEnvironment(providerId, environmentVars);

      if (providerId === 'openai' || providerId === 'codex') {
        ensureCodexIpv6Proxy();
      }

      const isGeminiProvider = providerId === 'google' || providerId === 'gemini';
      const isClaudeProvider = providerId === 'anthropic' || providerId === 'claude';
      const isCodexProvider = providerId === 'openai' || providerId === 'codex';
      const isCopilotProvider =
        providerId === 'copilot' || providerId === 'github' || providerId === 'githubcopilot';
      const isGrokProvider = providerId === 'grok' || providerId === 'xai';
      const shouldStartCliDirectly =
        !!directShellBinary &&
        (isGeminiProvider ||
          isClaudeProvider ||
          providerId === 'qwen' ||
          isGrokProvider ||
          ((isCodexProvider || isCopilotProvider) && requestedMode === 'login'));
      const directLaunchArgs =
        shouldStartCliDirectly &&
        (isCodexProvider || isCopilotProvider || isGrokProvider) &&
        requestedMode === 'login'
          ? [...directShellArgs, 'login']
          : shouldStartCliDirectly && isGrokProvider && requestedMode === 'relogin'
            ? [...directShellArgs, 'login']
            : directShellArgs;

      const { sessionId, windowId, streamId } = await startSetupTerminalSession({
        terminalService: activeTerminalService,
        workingDirectory: os.homedir(),
        environment: environmentVars,
        shellBinary: shouldStartCliDirectly ? directShellBinary || undefined : undefined,
        shellArgs: shouldStartCliDirectly ? directLaunchArgs : undefined,
      });
      const detectedShellFlavor = detectShellFlavor(
        shouldStartCliDirectly
          ? directShellBinary || undefined
          : activeTerminalService.getSession(windowId)?.shell
      );
      // For direct launches on Windows we do not execute through a shell, but we still
      // return `command` to clients/logging. Format that representation as PowerShell-safe.
      const launchShellFlavor =
        process.platform === 'win32' && shouldStartCliDirectly ? 'powershell' : detectedShellFlavor;
      const launchCommand = buildProviderLoginLaunchCommand({
        commandTokens,
        shellFlavor: launchShellFlavor,
        providerId,
        requestedMode,
      });
      attachSetupAuthDebugLogger({
        terminalService: activeTerminalService,
        windowId,
        streamId,
        providerId,
        mode: requestedMode,
      });
      registerSetupAuthDebugInputWindow({
        windowId,
        providerId,
        mode: requestedMode,
      });
      console.info('[Setup] Provider login terminal started', {
        providerId,
        requestedMode,
        sessionId,
        windowId,
        streamId,
        directLaunch: shouldStartCliDirectly,
        directLaunchArgs: shouldStartCliDirectly ? directLaunchArgs : [],
      });

      // Write the command to the terminal after a brief delay
      setTimeout(() => {
        try {
          const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
          if (!shouldStartCliDirectly) {
            activeTerminalService.writeToTerminal(windowId, `${launchCommand}${lineBreak}`);
          }
        } catch (writeError) {
          console.warn('[Setup] Failed to send provider login command to terminal:', writeError);
        }
      }, 500);

      res.json({
        success: true,
        data: {
          sessionId,
          windowId,
          streamId,
          command: launchCommand,
          provider: providerId,
        },
      });
    } catch (error) {
      console.error('[ERROR] [Setup] Failed to start provider login terminal:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start provider login',
      });
    }
  };
  router.post('/providers/:providerId/login-terminal', launchProviderLoginHandler);
  registerRoute('POST', '/providers/:providerId/login-terminal', launchProviderLoginHandler);

  const providerOauthCanaryHandler = async (req: Request, res: Response) => {
    try {
      const providerId = normalizeProviderId(req.params.providerId);
      if (!providerId) {
        res.status(400).json({ success: false, error: 'Invalid provider id' });
        return;
      }

      if (providerId !== 'google' && providerId !== 'gemini') {
        res.status(400).json({
          success: false,
          error: `Provider '${providerId}' does not support OAuth canary checks`,
        });
        return;
      }

      const prompt =
        typeof req.body?.prompt === 'string' && req.body.prompt.trim().length > 0
          ? req.body.prompt.trim().slice(0, 280)
          : PROVIDER_OAUTH_CANARY_DEFAULT_PROMPT;
      const invocation = await runGeminiOauthCanary(prompt);
      const stdout = invocation.stdout.trim();
      const stderr = invocation.stderr.trim();
      const combined = [stderr, stdout].filter(Boolean).join('\n').trim();
      const hasJsonResponseEvent = /"type"\s*:\s*"(content|message|result)"/.test(stdout);
      const verificationUrl = extractGeminiValidationLink(combined);

      if (!invocation.timedOut && invocation.exitCode === 0 && hasJsonResponseEvent) {
        console.info('[Setup] Gemini OAuth canary succeeded', {
          providerId,
          promptLength: prompt.length,
          exitCode: invocation.exitCode,
          signal: invocation.signal,
        });
        res.json({
          success: true,
          data: {
            ok: true,
            provider: 'gemini',
          },
        });
        return;
      }

      const classification = classifyGeminiOauthCanaryFailure(combined, invocation.timedOut);
      console.error(
        `[Setup] Gemini OAuth canary failed (type=${classification.errorType}, exitCode=${String(invocation.exitCode)}, signal=${String(invocation.signal)})\n${combined}`
      );
      res.json({
        success: true,
        data: {
          ok: false,
          provider: 'gemini',
          errorType: classification.errorType,
          message:
            classification.errorType === 'auth_required' && verificationUrl
              ? `${classification.message} Complete verification here: ${verificationUrl}`
              : classification.message,
          detail: combined,
          verificationUrl,
          exitCode: invocation.exitCode,
          signal: invocation.signal,
        },
      });
    } catch (error) {
      console.error('[ERROR] [Setup] OAuth canary failed unexpectedly:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run OAuth canary',
      });
    }
  };
  router.post('/providers/:providerId/oauth-canary', providerOauthCanaryHandler);
  registerRoute('POST', '/providers/:providerId/oauth-canary', providerOauthCanaryHandler);

  function buildSummary(descriptors: ProviderDescriptor[], thirdPartyConfigs: any[]) {
    const configMap = new Map<string, any>();
    thirdPartyConfigs.forEach(provider => {
      configMap.set(normalizeProviderId(provider.id), provider);
    });

    const providers = descriptors.map(descriptor => {
      if (descriptor.type === 'third-party') {
        const providerConfig = configMap.get(descriptor.id);
        const status = providerConfig?.status ?? 'disconnected';
        const isConnected = status === 'connected';
        return {
          providerId: descriptor.id,
          providerName: descriptor.displayName,
          type: descriptor.type,
          requiresAuth: true,
          status: {
            isConfigured: isConnected,
            isAuthenticated: isConnected,
            lastChecked: providerConfig?.updatedAt
              ? new Date(providerConfig.updatedAt)
              : new Date(),
            details: {
              status,
              url: providerConfig?.url,
              connectionType: providerConfig?.connectionType,
            },
          },
        };
      }

      return {
        providerId: descriptor.id,
        providerName: descriptor.displayName,
        type: descriptor.type,
        requiresAuth: descriptor.requiresAuth ?? false,
        status: {
          isConfigured: true,
          isAuthenticated: true,
          lastChecked: new Date(),
          details: {
            status: 'Available',
          },
        },
      };
    });

    const configuredProviders = providers.filter(p => p.status.isConfigured).length;
    const authenticatedProviders = providers.filter(p => p.status.isAuthenticated).length;

    return {
      totalProviders: providers.length,
      configuredProviders,
      authenticatedProviders,
      failedProviders: providers.filter(p => p.status.details.status === 'error').length,
      lastChecked: new Date(),
      providers,
    };
  }

  async function getDescriptors(): Promise<ProviderDescriptor[]> {
    return toolsProviderService.listProviders();
  }

  const getProvidersSummaryHandler = async (_req: Request, res: Response) => {
    try {
      const [descriptors, thirdPartyConfigs] = await Promise.all([
        getDescriptors(),
        thirdPartyService.listProviders(),
      ]);

      const summary = buildSummary(descriptors, thirdPartyConfigs);
      res.json({ success: true, data: summary });
    } catch (error) {
      console.error('Failed to get provider setup status:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  };
  router.get('/providers', getProvidersSummaryHandler);
  registerRoute('GET', '/providers', getProvidersSummaryHandler);

  const listAvailableProvidersHandler = async (_req: Request, res: Response) => {
    try {
      const descriptors = await getDescriptors();
      res.json({
        success: true,
        data: {
          providers: descriptors.map(descriptor => ({
            id: descriptor.id,
            name: descriptor.displayName,
            type: descriptor.type,
            requiresAuth: descriptor.requiresAuth ?? false,
          })),
          total: descriptors.length,
        },
      });
    } catch (error) {
      console.error('Failed to get available providers:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve available providers' });
    }
  };
  router.get('/providers/available', listAvailableProvidersHandler);
  registerRoute('GET', '/providers/available', listAvailableProvidersHandler);

  const getProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptors = await getDescriptors();
      const descriptor = descriptors.find(d => d.id === normalizeProviderId(providerId));

      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      const thirdPartyConfigs = await thirdPartyService.listProviders();
      const summary = buildSummary([descriptor], thirdPartyConfigs);
      res.json({ success: true, data: summary.providers[0] });
    } catch (error) {
      console.error(`Failed to get setup status for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  };
  router.get('/providers/:providerId', getProviderHandler);
  registerRoute('GET', '/providers/:providerId', getProviderHandler);

  const initiateProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const result = await toolsProviderService.initiateOAuth(providerId);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to initiate setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to initiate provider setup' });
    }
  };
  router.post('/providers/:providerId/initiate', initiateProviderHandler);
  registerRoute('POST', '/providers/:providerId/initiate', initiateProviderHandler);

  const completeProviderHandler = async (req: Request, res: Response) => {
    try {
      const { code, state } = req.body;
      if (typeof code !== 'string' || typeof state !== 'string') {
        res.status(400).json({ success: false, error: 'code and state are required' });
        return;
      }

      const result = await toolsProviderService.completeOAuth(code, state);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to complete setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to complete provider setup' });
    }
  };
  router.post('/providers/:providerId/complete', completeProviderHandler);
  registerRoute('POST', '/providers/:providerId/complete', completeProviderHandler);

  const resetProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      await toolsProviderService.removeProvider(providerId);
      res.json({ success: true });
    } catch (error) {
      console.error(`Failed to reset setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to reset provider setup' });
    }
  };
  router.post('/providers/:providerId/reset', resetProviderHandler);
  registerRoute('POST', '/providers/:providerId/reset', resetProviderHandler);

  const getProviderWizardHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(
        d => d.id === normalizeProviderId(providerId)
      );
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          providerId: descriptor.id,
          steps: [
            {
              id: 'authorize',
              title: 'Authorize Provider',
              description: 'Connect your account to enable tools.',
            },
            {
              id: 'verify',
              title: 'Verify Connection',
              description: 'Confirm the provider is reachable.',
            },
          ],
        },
      });
    } catch (error) {
      console.error(`Failed to get setup wizard for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve setup wizard flow' });
    }
  };
  router.get('/providers/:providerId/wizard', getProviderWizardHandler);
  registerRoute('GET', '/providers/:providerId/wizard', getProviderWizardHandler);

  const validateWizardStepHandler = async (_req: Request, res: Response) => {
    res.json({ success: true, data: { isValid: true } });
  };
  router.post('/providers/:providerId/wizard/:stepId/validate', validateWizardStepHandler);
  registerRoute(
    'POST',
    '/providers/:providerId/wizard/:stepId/validate',
    validateWizardStepHandler
  );

  const guidedInstructionsHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(
        d => d.id === normalizeProviderId(providerId)
      );
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          instructions: `Connect ${descriptor.displayName} by authorizing the integration and verifying access.`,
          context: req.body || {},
        },
      });
    } catch (error) {
      console.error(
        `Failed to generate guided instructions for provider ${req.params.providerId}:`,
        error
      );
      res.status(500).json({ success: false, error: 'Failed to generate guided instructions' });
    }
  };
  router.post('/providers/:providerId/guided-instructions', guidedInstructionsHandler);
  registerRoute('POST', '/providers/:providerId/guided-instructions', guidedInstructionsHandler);

  return router;
}
