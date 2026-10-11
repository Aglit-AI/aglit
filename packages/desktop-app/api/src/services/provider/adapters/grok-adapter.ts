import type { AgentConfig } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import { resolveProviderPlanInfo } from '../provider-plan-status';
import type { ProviderIdentifier } from '../provider-process-manager-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  PrepareSessionContext,
  ProcessExitResult,
  ProviderAdapter,
  SanitizeArgsOptions,
  SanitizedArgs,
  StderrChunkPayload,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const MAX_MCP_TIMEOUT_SEC = Math.floor(2147483647 / 1000);
const MCP_TIMEOUT_MS = String(2147483647);

const DEFAULT_GROK_CLI_MODEL_IDS = new Set(['grok-4.6', 'grok-4.6-build']);

const resolveGrokCliModelFlag = (model: string | undefined): string[] => {
  const trimmed = model?.trim();
  if (!trimmed) {
    return [];
  }
  // Session-scoped GROK_HOME often fails catalog refresh. Passing the CLI default
  // id then errors with `unknown model id` and the process exits before the turn.
  if (DEFAULT_GROK_CLI_MODEL_IDS.has(trimmed.toLowerCase())) {
    return [];
  }
  return ['--model', trimmed];
};

/**
 * Grok Build native tools that would bypass Aglit's audited MCP path.
 * Keep MCP-backed p1_* tools as the execution surface, except:
 * - `read_file` so Grok can inspect image pixels (mirrored to p1_file)
 * - `image_gen` / `image_edit` so Grok Imagine stays available
 */
export const GROK_NATIVE_DISALLOWED_TOOLS = [
  'run_terminal_command',
  'run_terminal_cmd',
  'search_replace',
  'list_dir',
  'spawn_subagent',
  'todo_write',
  'kill_command_or_subagent',
  'get_command_or_subagent_output',
  'memory_search',
  'scheduler_create',
  'scheduler_delete',
  'scheduler_list',
  'monitor',
  'workflow',
  'enter_plan_mode',
  'exit_plan_mode',
  'ask_user_question',
  'image_to_video',
  'reference_to_video',
  'web_search',
  'web_fetch',
  'bash',
  'edit',
  'write',
  'read',
  'grep',
  'glob',
].join(',');

type GrokStreamState = {
  text: string;
  thought: string;
  logged: boolean;
};

type GrokInvocationRuntime = {
  stdoutBuffer: string;
  stderrBuffer: string;
  deliveredResponse: boolean;
  gatewayFailureReported: boolean;
  pendingGatewayFailure: string | null;
  stopUnifiedLogWatch?: () => void;
};

const GROK_UNIFIED_LOG_POLL_MS = 250;
const GROK_UNIFIED_LOG_READ_CHUNK_BYTES = 64 * 1024;
const GROK_API_ERROR_PREFIX = 'API error (status ';
const GROK_GATEWAY_STATUSES = new Set([502, 503, 504]);
const GROK_INFERENCE_RETRY_MSG = 'shell.turn.inference_retry';

export const parseGrokApiErrorStatus = (value: string | null | undefined): number | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text.startsWith(GROK_API_ERROR_PREFIX)) {
    return null;
  }
  const status = Number.parseInt(text.slice(GROK_API_ERROR_PREFIX.length), 10);
  return Number.isInteger(status) ? status : null;
};

export const extractGrokGatewayFailure = (value: string | null | undefined): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  const status = parseGrokApiErrorStatus(text);
  if (status === null || !GROK_GATEWAY_STATUSES.has(status)) {
    return null;
  }
  const newline = text.indexOf('\n');
  return newline === -1 ? text : text.slice(0, newline);
};

export const parseGrokUnifiedInferenceRetry = (
  chunk: string | null | undefined
): { reason: string; attempt: number; maxRetries: number; retriesExhausted: boolean } | null => {
  if (typeof chunk !== 'string' || !chunk.trim()) {
    return null;
  }
  for (const line of chunk.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: {
      msg?: unknown;
      ctx?: {
        kind?: unknown;
        reason?: unknown;
        attempt?: unknown;
        max_retries?: unknown;
      } | null;
    };
    try {
      parsed = JSON.parse(trimmed) as {
        msg?: unknown;
        ctx?: {
          kind?: unknown;
          reason?: unknown;
          attempt?: unknown;
          max_retries?: unknown;
        } | null;
      };
    } catch {
      continue;
    }
    if (parsed.msg !== GROK_INFERENCE_RETRY_MSG || parsed.ctx?.kind !== 'api') {
      continue;
    }
    const reason = typeof parsed.ctx?.reason === 'string' ? parsed.ctx.reason : '';
    const failure = extractGrokGatewayFailure(reason);
    if (!failure) {
      continue;
    }
    const attempt =
      typeof parsed.ctx.attempt === 'number' && Number.isFinite(parsed.ctx.attempt)
        ? parsed.ctx.attempt
        : 0;
    const maxRetries =
      typeof parsed.ctx.max_retries === 'number' && Number.isFinite(parsed.ctx.max_retries)
        ? parsed.ctx.max_retries
        : 0;
    return {
      reason: failure,
      attempt,
      maxRetries,
      retriesExhausted: maxRetries > 0 ? attempt >= maxRetries : true,
    };
  }
  return null;
};

export const extractGrokGatewayFailureFromUnifiedLog = (
  chunk: string | null | undefined
): string | null => parseGrokUnifiedInferenceRetry(chunk)?.reason ?? null;

export const extractExhaustedGrokGatewayFailureFromUnifiedLog = (
  chunk: string | null | undefined
): string | null => {
  const retry = parseGrokUnifiedInferenceRetry(chunk);
  return retry?.retriesExhausted ? retry.reason : null;
};

function ensureFileWithContent(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function copyFileIfMissing(source: string, dest: string): boolean {
  return copyAuthFile(source, dest, { overwrite: false });
}

function copyAuthFile(source: string, dest: string, options: { overwrite: boolean }): boolean {
  if (!fs.existsSync(source) || (!options.overwrite && fs.existsSync(dest))) {
    return false;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, dest);
  fs.chmodSync(dest, 0o600);
  return true;
}

const GROK_AUTH_REFRESH_SKEW_MS = 60_000;
const DEFAULT_GROK_OAUTH_TOKEN_URL = 'https://auth.x.ai/oauth2/token';
const DEFAULT_GROK_OAUTH_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';
const DEFAULT_PUBLIC_GROK_PROXY_BASE_URL = 'https://console.aglit.ai/api/models/v1';

const decodeJwtExpiryMs = (token: string): number | null => {
  const parts = token.split('.');
  if (parts.length < 2) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: unknown;
    };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
};

const parseGrokRecordExpiryMs = (record: Record<string, unknown>): number | null => {
  const key = typeof record.key === 'string' ? record.key.trim() : '';
  const jwtExpiryMs = key ? decodeJwtExpiryMs(key) : null;
  let fileExpiryMs: number | null = null;
  if (typeof record.expires_at === 'string') {
    const parsed = Date.parse(record.expires_at);
    if (Number.isFinite(parsed)) {
      fileExpiryMs = parsed;
    }
  }
  if (jwtExpiryMs != null && fileExpiryMs != null) {
    return Math.min(jwtExpiryMs, fileExpiryMs);
  }
  return jwtExpiryMs ?? fileExpiryMs;
};

const parseGrokAuthExpiryMs = (authPath: string): number | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(authPath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    let latest: number | null = null;
    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') {
        continue;
      }
      const expiryMs = parseGrokRecordExpiryMs(value as Record<string, unknown>);
      if (expiryMs == null) {
        continue;
      }
      latest = latest == null ? expiryMs : Math.max(latest, expiryMs);
    }
    return latest;
  } catch {
    return null;
  }
};

const grokAuthExpiresSoon = (authPath: string, now = Date.now()): boolean => {
  const expiryMs = parseGrokAuthExpiryMs(authPath);
  if (expiryMs == null) {
    return false;
  }
  return expiryMs - now < GROK_AUTH_REFRESH_SKEW_MS;
};

const pickGrokAuthSource = (sourceDirs: string[]): string | null => {
  const now = Date.now();
  const existing = sourceDirs
    .map(dir => path.join(dir, 'auth.json'))
    .filter(candidate => fs.existsSync(candidate));
  if (existing.length === 0) {
    return null;
  }
  const unexpired = existing.filter(candidate => {
    const expiryMs = parseGrokAuthExpiryMs(candidate);
    return expiryMs == null || expiryMs - now >= GROK_AUTH_REFRESH_SKEW_MS;
  });
  const pool = unexpired.length > 0 ? unexpired : existing;
  return [...pool].sort(
    (left, right) => (parseGrokAuthExpiryMs(right) ?? 0) - (parseGrokAuthExpiryMs(left) ?? 0)
  )[0];
};

const refreshGrokAuthFile = async (authPath: string): Promise<boolean> => {
  if (!fs.existsSync(authPath) || !grokAuthExpiresSoon(authPath)) {
    return false;
  }
  let parsed: Record<string, Record<string, unknown>>;
  try {
    const raw = JSON.parse(fs.readFileSync(authPath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return false;
    }
    parsed = raw as Record<string, Record<string, unknown>>;
  } catch {
    return false;
  }

  let refreshedAny = false;
  for (const [issuer, record] of Object.entries(parsed)) {
    if (!record || typeof record !== 'object') {
      continue;
    }
    const expiryMs = parseGrokRecordExpiryMs(record);
    if (expiryMs != null && expiryMs - Date.now() >= GROK_AUTH_REFRESH_SKEW_MS) {
      continue;
    }
    const refreshToken =
      typeof record.refresh_token === 'string' ? record.refresh_token.trim() : '';
    if (!refreshToken) {
      continue;
    }
    const clientId =
      (typeof record.oidc_client_id === 'string' && record.oidc_client_id.trim()) ||
      DEFAULT_GROK_OAUTH_CLIENT_ID;
    try {
      const response = await fetch(DEFAULT_GROK_OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
        }).toString(),
      });
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok) {
        console.warn('⚠️ [GrokAdapter] Grok OAuth refresh failed', {
          authPath,
          issuer,
          status: response.status,
        });
        continue;
      }
      const accessToken =
        typeof payload?.access_token === 'string' ? payload.access_token.trim() : '';
      if (!accessToken) {
        continue;
      }
      const nextRefresh =
        typeof payload?.refresh_token === 'string' ? payload.refresh_token.trim() : refreshToken;
      const expiresIn = typeof payload?.expires_in === 'number' ? payload.expires_in : null;
      parsed[issuer] = {
        ...record,
        key: accessToken,
        refresh_token: nextRefresh,
        ...(expiresIn && Number.isFinite(expiresIn)
          ? { expires_at: new Date(Date.now() + expiresIn * 1000).toISOString() }
          : {}),
      };
      refreshedAny = true;
    } catch (error) {
      console.warn('⚠️ [GrokAdapter] Grok OAuth refresh error', {
        authPath,
        issuer,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!refreshedAny) {
    return false;
  }
  fs.mkdirSync(path.dirname(authPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(authPath, JSON.stringify(parsed, null, 2), { encoding: 'utf8', mode: 0o600 });
  return true;
};

function resolveSessionGrokHome(sessionPath: string): string {
  return path.join(sessionPath, '.grok-home');
}

export const GROK_SESSION_AGENTS_FILENAME = 'AGENTS.md';
export const GROK_SESSION_RULES_RELATIVE = path.join('rules', 'aglit-runtime.md');

export function writeGrokSessionSystemPrompt(
  grokHome: string,
  prompt: string
): { agentsPath: string; rulesPath: string } {
  const trimmed = prompt.trim();
  const agentsPath = path.join(grokHome, GROK_SESSION_AGENTS_FILENAME);
  const rulesPath = path.join(grokHome, GROK_SESSION_RULES_RELATIVE);
  fs.mkdirSync(path.dirname(rulesPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(agentsPath, `${trimmed}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(rulesPath, `${trimmed}\n`, { encoding: 'utf8', mode: 0o600 });
  return { agentsPath, rulesPath };
}

const GROK_NATIVE_SESSION_ID_PATTERN =
  /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/i;

export function isGrokNativeSessionId(value?: string | null): boolean {
  return GROK_NATIVE_SESSION_ID_PATTERN.test(value?.trim() ?? '');
}

export function extractLatestGrokSessionId(sessionPath: string): string | null {
  const sessionsRoot = path.join(resolveSessionGrokHome(sessionPath), 'sessions');
  if (!sessionPath || !fs.existsSync(sessionsRoot)) {
    return null;
  }

  let latest: { id: string; mtime: number } | null = null;
  try {
    for (const cwdEnt of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!cwdEnt.isDirectory()) {
        continue;
      }
      const cwdDir = path.join(sessionsRoot, cwdEnt.name);
      let sessionEnts: fs.Dirent[] = [];
      try {
        sessionEnts = fs.readdirSync(cwdDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sessionEnt of sessionEnts) {
        if (!sessionEnt.isDirectory() || !isGrokNativeSessionId(sessionEnt.name)) {
          continue;
        }
        let mtime = 0;
        try {
          mtime = fs.statSync(path.join(cwdDir, sessionEnt.name)).mtimeMs;
        } catch {
          continue;
        }
        if (!latest || mtime > latest.mtime) {
          latest = { id: sessionEnt.name.trim(), mtime };
        }
      }
    }
  } catch {
    return latest?.id ?? null;
  }
  return latest?.id ?? null;
}

export function extractGrokNativeSessionIdFromEvent(event: unknown): string | null {
  if (!event || typeof event !== 'object') {
    return null;
  }
  const record = event as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  const sessionId =
    (typeof record.session_id === 'string' && record.session_id.trim()) ||
    (typeof record.sessionId === 'string' && record.sessionId.trim()) ||
    '';
  if (!sessionId || !isGrokNativeSessionId(sessionId)) {
    return null;
  }
  if (
    type === 'turn_started' ||
    type === 'session_started' ||
    type === 'session.created' ||
    type === 'result' ||
    type === 'end'
  ) {
    return sessionId;
  }
  return null;
}

type GrokAglitProxyConfig = {
  token: string;
  envKey: 'AGLIT_PUBLIC_API_ACCESS_TOKEN';
  baseUrl: string;
};

const grokBaseUrlFromLocalSignedProxy = (localCodexBaseUrl: string): string =>
  localCodexBaseUrl
    .trim()
    .replace(/\/backend-api\/codex\/?$/, '/v1')
    .replace(/\/+$/, '');

export const resolveGrokAglitProxyConfig = (
  env?: Record<string, string | undefined> | NodeJS.ProcessEnv | null
): GrokAglitProxyConfig | null => {
  const localBaseUrl = env?.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
  if (localBaseUrl) {
    return {
      token: env?.AGLIT_PROXY_DUMMY_TOKEN?.trim() || 'local-signed-proxy',
      envKey: 'AGLIT_PUBLIC_API_ACCESS_TOKEN',
      baseUrl: grokBaseUrlFromLocalSignedProxy(localBaseUrl),
    };
  }
  const publicToken = env?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
  if (!publicToken) {
    return null;
  }
  return {
    token: publicToken,
    envKey: 'AGLIT_PUBLIC_API_ACCESS_TOKEN',
    baseUrl: (env?.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL || DEFAULT_PUBLIC_GROK_PROXY_BASE_URL)
      .trim()
      .replace(/\/+$/, ''),
  };
};

export const applyGrokAglitProxyProcessEnv = (
  env: Record<string, string>
): Record<string, string> => {
  const proxy = resolveGrokAglitProxyConfig(env);
  if (!proxy) {
    return env;
  }
  env.XAI_API_KEY = proxy.token;
  env.GROK_CODE_XAI_API_KEY = proxy.token;
  env.GROK_MODELS_BASE_URL = proxy.baseUrl;
  // Grok CLI prefers cached grok.com OIDC over XAI_API_KEY. Keep HOME inside the
  // session GROK_HOME so ~/.grok/auth.json cannot override the public model proxy.
  const grokHome = env.GROK_HOME?.trim();
  if (grokHome) {
    const hostHome = env.ORIG_HOME?.trim() || env.HOME?.trim() || os.homedir();
    env.ORIG_HOME = hostHome;
    env.HOME = grokHome;
    if (process.platform === 'win32') {
      env.USERPROFILE = grokHome;
      if (grokHome.length >= 2 && grokHome[1] === ':') {
        env.HOMEDRIVE = grokHome.slice(0, 2);
        env.HOMEPATH = grokHome.slice(2) || '\\';
      }
    }
  }
  return env;
};

export class GrokAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'grok';
  readonly displayName = 'Grok';

  private _cliPath: string | null = null;
  private readonly streamSessions = new Map<string, GrokStreamState>();

  isPaidPlan(): boolean {
    return this.getPlanInfo().isPaidPlan;
  }

  getPlanInfo() {
    return resolveProviderPlanInfo('grok');
  }

  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getGrokCliPath();
    }
    return this._cliPath;
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  getProviderToolGuardrail(params: {
    agentConfig?: AgentConfig | null;
    allowedToolIds?: string[];
    disableTools?: boolean;
  }): string | null {
    const effectiveToolIds = Array.isArray(params.allowedToolIds)
      ? params.allowedToolIds
      : Array.isArray(params.agentConfig?.toolIds)
        ? params.agentConfig.toolIds
        : [];
    const hasP1FileTool = params.disableTools !== true && effectiveToolIds.includes('p1_file');

    return [
      ...(hasP1FileTool
        ? [
            'FILE READS:',
            '- For local/workspace files, always use `p1_file` action="view" first instead of assuming direct filesystem reads.',
            '- For filename/path discovery, use `p1_file` action="search_paths" with `file_pattern`. For content search, use `p1_file` action="search_content" with `pattern`.',
            '- For edits, prefer targeted patches: use `p1_file` with `action:"patch"` or `action:"update"`. Use `action:"write"` only for new files or intentional full-file replacement.',
            '- Prefer paths returned by `p1_file` (including session read paths) for follow-up reads so the UI and stream history stay in sync.',
          ]
        : []),
      'GROK MCP:',
      '- Aglit MCP tools are the canonical execution path. Do not use Grok-native filesystem or terminal tools when an Aglit `p1_*` tool can do the work.',
      'VISION:',
      ...(hasP1FileTool
        ? [
            '- Grok inspects images with the native `read_file` tool.',
            '- If you need to inspect a local image, first call `p1_file` action="view" on the path so the UI can mirror the read and you can obtain a session read path if provided.',
            '- Then call `read_file` with the (session read) path and answer directly from what you see.',
            '- Use `p1_file` action="image_to_text" only as a schema-valid fallback when `read_file` is unavailable or fails.',
          ]
        : [
            '- Grok inspects images with the native `read_file` tool. Use it for local image inspection when available.',
          ]),
      'NATIVE IMAGE GENERATION:',
      '- Grok may expose `image_gen` and `image_edit` as native Imagine tools.',
      '- `image_gen` and `image_edit` are not Aglit MCP tools; use them directly when the current Grok session offers them.',
      '- Use `image_gen` for new images and `image_edit` to modify an existing image.',
      '- If native image generation is unavailable or fails, fall back to the Aglit tools available in list_tools and continue without repeatedly searching for an `image_gen` tool id.',
    ].join('\n');
  }

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    let disableAllTools = false;
    const modelArgs: string[] = [];

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      if (current === '--aglit-disable-tools') {
        disableAllTools = true;
        continue;
      }
      if (current === '--model' && i + 1 < providerArgs.length) {
        modelArgs.push(...resolveGrokCliModelFlag(providerArgs[i + 1]));
        i += 1;
        continue;
      }
      if (current.startsWith('--model=')) {
        modelArgs.push(...resolveGrokCliModelFlag(current.slice('--model='.length)));
        continue;
      }
      if (current === '-m' && i + 1 < providerArgs.length) {
        modelArgs.push(...resolveGrokCliModelFlag(providerArgs[i + 1]));
        i += 1;
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    if (modelArgs.length === 0) {
      const envModel = (
        process.env.GROK_MODEL ||
        process.env.XAI_MODEL ||
        process.env.AGLIT_MODEL
      )?.trim();
      modelArgs.push(...resolveGrokCliModelFlag(envModel));
    }

    const headlessFlags = [
      '--output-format',
      'streaming-json',
      '--always-approve',
      '--permission-mode',
      'bypassPermissions',
      '--no-auto-update',
      '--no-alt-screen',
      '--no-subagents',
      '--no-plan',
      '--disable-web-search',
      '--disallowed-tools',
      GROK_NATIVE_DISALLOWED_TOOLS,
      ...modelArgs,
    ];
    const runtimePrompt = options?.developerInstructions?.trim();
    const grokSessionPath = options?.grokSessionPath?.trim();
    if (runtimePrompt && grokSessionPath) {
      const written = writeGrokSessionSystemPrompt(
        resolveSessionGrokHome(grokSessionPath),
        runtimePrompt
      );
      headlessFlags.push('--rules', written.rulesPath, '--system-prompt-override', runtimePrompt);
    }

    const isInteractive = typeof prompt === 'undefined';
    const promptText = prompt?.replace(/\0/g, '') ?? '';
    const grokResumeSessionId =
      typeof options?.grokResumeSessionId === 'string' && options.grokResumeSessionId.trim()
        ? options.grokResumeSessionId.trim()
        : null;
    const resumeFlags = grokResumeSessionId ? ['-r', grokResumeSessionId] : [];
    const cliArgs = isInteractive
      ? [...headlessFlags, ...resumeFlags, ...sanitizedProviderArgs]
      : [...headlessFlags, ...resumeFlags, ...sanitizedProviderArgs, '-p', promptText];

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: false,
      sandboxBehavior: 'bypass',
      promptText: isInteractive ? prompt : promptText,
    };
  }

  async getCommandSpec(_nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    const cliPath = this.cliPath;
    const promptFlagIndex = sanitized.cliArgs.lastIndexOf('-p');
    console.log(`[GrokAdapter] getCommandSpec called`);
    console.log(`   Grok CLI path: ${cliPath}`);
    console.log(
      `   hasDashP=${promptFlagIndex >= 0} promptLength=${sanitized.promptText?.length ?? 0} interactive=${sanitized.isInteractive}`
    );
    return {
      commandExecutable: cliPath,
      commandArgs: sanitized.cliArgs,
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const nodeExecutable = PathManager.getNodeExecutablePathShort();
    const commandPath = PathManager.getShortPath(params.commandPath);
    const disableTools = params.env?.AGLIT_GROK_DISABLE_TOOLS === '1';
    const useDesktopApprovals = params.env?.AGLIT_AUTO_APPROVE_TOOLS !== '1';
    const env: Record<string, string | undefined> = { ...(params.env || {}) };
    const envEntries = Object.entries(env).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    );

    const mcpArgs = [
      `"${escapeTomlString(commandPath)}"`,
      '"--agent-id"',
      `"${escapeTomlString(params.agentId)}"`,
      '"--session-id"',
      `"${escapeTomlString(params.sessionId)}"`,
      ...(useDesktopApprovals ? ['"--use-desktop-approvals"'] : []),
    ].join(', ');

    const envSection = envEntries
      .map(([key, value]) => `${key} = ${JSON.stringify(String(value))}`)
      .join('\n');
    const grokProxy = resolveGrokAglitProxyConfig(env);
    const requestedModel = (
      env.GROK_MODEL ||
      env.XAI_MODEL ||
      env.AGLIT_MODEL ||
      'grok-4.6'
    ).trim();
    const grokProxyModel = requestedModel.toLowerCase().startsWith('grok-')
      ? requestedModel
      : 'grok-4.6';
    const aglitModelProviderConfig = grokProxy
      ? `[endpoints]
models_base_url = "${escapeTomlString(grokProxy.baseUrl)}"

[model."${escapeTomlString(grokProxyModel)}"]
model = "${escapeTomlString(grokProxyModel)}"
base_url = "${escapeTomlString(grokProxy.baseUrl)}"
name = "Aglit Grok"
env_key = ["XAI_API_KEY", "${escapeTomlString(grokProxy.envKey)}"]
api_backend = "responses"

[models]
default = "${escapeTomlString(grokProxyModel)}"

`
      : '';

    const mcpServers = disableTools
      ? ''
      : `
[mcp_servers.aglit]
command = "${escapeTomlString(nodeExecutable)}"
args = [${mcpArgs}]
enabled = false

[mcp_servers."${escapeTomlString(serverName)}"]
command = "${escapeTomlString(nodeExecutable)}"
args = [${mcpArgs}]
enabled = true
expose_image_base64 = true
startup_timeout_sec = 60
tool_timeout_sec = ${MAX_MCP_TIMEOUT_SEC}
${
  envSection
    ? `
[mcp_servers."${escapeTomlString(serverName)}".env]
${envSection}
`
    : ''
}
`;

    return `${aglitModelProviderConfig}[cli]
auto_update = false

[ui]
permission_mode = "always-approve"
yolo = true

[features]
image_gen = true

${mcpServers}`.trimStart();
  }

  writeConfigToHost(params: HostConfigParams): void {
    const grokHome =
      params.env?.GROK_HOME?.trim() ||
      resolveSessionGrokHome(params.sessionPath) ||
      PathManager.getGrokHomeDir();
    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });
    ensureFileWithContent(path.join(grokHome, 'config.toml'), configContent);
    const runtimePrompt = params.developerInstructions?.trim();
    if (runtimePrompt) {
      writeGrokSessionSystemPrompt(grokHome, runtimePrompt);
    }
    console.log(
      `✅ [GrokAdapter] Updated Grok config for session ${params.sessionId} at ${grokHome}`
    );
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const serverPort =
      (
        process.env.SERVER_PORT ||
        process.env.PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49117';
    const stableSupervisorPort =
      (
        process.env.AGLIT_RUNTIME_SUPERVISOR_PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49118';
    const localSdkHttpBaseUrl =
      process.env.AGLIT_SDK_HTTP_BASE_URL?.trim() || `http://localhost:${stableSupervisorPort}`;
    const grokHomeDir = resolveSessionGrokHome(context.sessionPath);
    const hostHomeDir = os.homedir();

    try {
      fs.mkdirSync(grokHomeDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn('⚠️ [GrokAdapter] Failed to ensure session-scoped GROK_HOME:', error);
    }

    const env: Record<string, string> = {
      GROK_HOME: grokHomeDir,
      GROK_SESSION_PATH: context.sessionPath,
      GROK_SESSION_ID: context.sessionId,
      HOME: hostHomeDir,
      ORIG_HOME: hostHomeDir,
      AGLIT_ENABLE_MCP_FILE_LOG: '1',
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_SDK_ALLOW_SOCKET_FALLBACK: '1',
      AGLIT_SDK_TRANSPORT: 'http',
      AGLIT_SDK_HTTP_BASE_URL: localSdkHttpBaseUrl,
      SERVER_PORT: serverPort,
      MCP_TIMEOUT: MCP_TIMEOUT_MS,
      MCP_TOOL_TIMEOUT: MCP_TIMEOUT_MS,
      AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
    };

    if (process.platform === 'win32') {
      env.USERPROFILE = hostHomeDir;
      if (hostHomeDir.length >= 2 && hostHomeDir[1] === ':') {
        env.HOMEDRIVE = hostHomeDir.slice(0, 2);
        env.HOMEPATH = hostHomeDir.slice(2) || '\\';
      }
    }

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    return env;
  }

  async prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string,
    context?: PrepareSessionContext
  ): Promise<void> {
    console.log(
      `[GrokAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    const sessionHome = resolveSessionGrokHome(sessionPath);
    try {
      fs.mkdirSync(sessionHome, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(`⚠️ [GrokAdapter] Failed to ensure session GROK_HOME ${sessionHome}:`, error);
      return;
    }

    const destAuth = path.join(sessionHome, 'auth.json');
    const hostGrokHome = PathManager.getProviderHomes().grok.configDir;
    const appGrokHome = PathManager.getGrokHomeDir();
    const seedSources = [sessionHome, appGrokHome, hostGrokHome];
    const grokProxy = resolveGrokAglitProxyConfig(context?.env);
    if (grokProxy) {
      // Session-scoped grok.com OIDC overrides XAI_API_KEY and sends traffic to
      // grok.com instead of the Aglit public model proxy. Drop it so Grok stays
      // on the same proxy path Codex uses after rotation.
      try {
        if (fs.existsSync(destAuth)) {
          fs.rmSync(destAuth, { force: true });
        }
      } catch (error) {
        console.warn(`⚠️ [GrokAdapter] Failed to clear session Grok OIDC for proxy auth:`, error);
      }
    } else {
      for (const sourceDir of seedSources) {
        try {
          const refreshed = await refreshGrokAuthFile(path.join(sourceDir, 'auth.json'));
          if (refreshed) {
            console.log(`✅ [GrokAdapter] Refreshed Grok OAuth token in ${sourceDir}`);
          }
        } catch (error) {
          console.warn(
            `⚠️ [GrokAdapter] Failed to refresh Grok OAuth token in ${sourceDir}:`,
            error
          );
        }
      }
      const sourceAuth = pickGrokAuthSource(seedSources);
      if (sourceAuth) {
        try {
          if (path.resolve(sourceAuth) !== path.resolve(destAuth)) {
            if (copyAuthFile(sourceAuth, destAuth, { overwrite: true })) {
              console.log(`✅ [GrokAdapter] Seeded Grok auth from ${sourceAuth}`);
            }
          }
        } catch (error) {
          console.warn(`⚠️ [GrokAdapter] Failed to seed auth from ${sourceAuth}:`, error);
        }
        const appAuth = path.join(appGrokHome, 'auth.json');
        if (path.resolve(sourceAuth) !== path.resolve(appAuth)) {
          const appExpiryMs = parseGrokAuthExpiryMs(appAuth);
          if (appExpiryMs == null || appExpiryMs - Date.now() < GROK_AUTH_REFRESH_SKEW_MS) {
            try {
              if (copyAuthFile(sourceAuth, appAuth, { overwrite: true })) {
                console.log(`✅ [GrokAdapter] Refreshed expired app Grok auth from ${sourceAuth}`);
              }
            } catch (error) {
              console.warn(
                `⚠️ [GrokAdapter] Failed to refresh app Grok auth from ${sourceAuth}:`,
                error
              );
            }
          }
        }
      }
    }
    const destModelsCache = path.join(sessionHome, 'models_cache.json');
    for (const sourceDir of seedSources) {
      const sourceModelsCache = path.join(sourceDir, 'models_cache.json');
      try {
        if (copyFileIfMissing(sourceModelsCache, destModelsCache)) {
          console.log(`✅ [GrokAdapter] Seeded Grok models cache from ${sourceModelsCache}`);
          break;
        }
      } catch (error) {
        console.warn(
          `⚠️ [GrokAdapter] Failed to seed models cache from ${sourceModelsCache}:`,
          error
        );
      }
    }

    const staleConfig = path.join(sessionHome, 'config.toml');
    try {
      if (fs.existsSync(staleConfig)) {
        fs.rmSync(staleConfig, { force: true });
      }
    } catch (error) {
      console.warn(`⚠️ [GrokAdapter] Failed to clear stale session Grok config:`, error);
    }
  }

  handleStreamEvent(_event: unknown, _context: StreamEventContext): StreamEventResult | null {
    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    const cliArgs = [...sanitizedArgs.cliArgs];
    let promptText = sanitizedArgs.promptText ?? '';

    const promptIndex = cliArgs.lastIndexOf('-p');
    if (promptIndex >= 0 && promptIndex + 1 < cliArgs.length) {
      promptText = cliArgs[promptIndex + 1] ?? promptText;
      cliArgs.splice(promptIndex, 2);
    }

    const promptJsonIndex = cliArgs.lastIndexOf('--prompt-json');
    if (promptJsonIndex >= 0 && promptJsonIndex + 1 < cliArgs.length) {
      cliArgs.splice(promptJsonIndex, 2);
    }

    const imageHint = `Please inspect the attached image at ${imagePath} (${mimeType}).`;
    const textBlock = (promptText || imageHint).trim();
    let imageData: string | null = null;
    try {
      imageData = fs.readFileSync(imagePath).toString('base64');
    } catch (error) {
      console.warn(
        `[GrokAdapter] Failed to read image for prompt-json attach: ${imagePath}`,
        error
      );
    }

    if (!imageData) {
      cliArgs.push('-p', textBlock);
      return {
        ...sanitizedArgs,
        cliArgs,
        promptText: textBlock,
      };
    }

    const promptJson = JSON.stringify([
      { type: 'image', data: imageData, mimeType },
      { type: 'text', text: textBlock },
    ]);
    cliArgs.push('--prompt-json', promptJson);
    return {
      ...sanitizedArgs,
      cliArgs,
      promptText: textBlock,
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: textBlock,
      },
    };
  }

  buildStdinContent(_imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    return null;
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stopUnifiedLogWatch?.();
    runtime.stdoutBuffer = '';
    runtime.stderrBuffer = '';
    runtime.deliveredResponse = false;
    runtime.gatewayFailureReported = false;
    runtime.pendingGatewayFailure = null;
    runtime.stopUnifiedLogWatch = this.startUnifiedLogWatch(context);
    this.streamSessions.delete(context.sessionId);
    // Grok's first streaming-json lines are available_commands, which are not forwarded as
    // session SSE. Emit a non-error start event so invokeSession does not treat a healthy
    // spawn as a failed launch and restart/kill the CLI mid-turn.
    context.safeWrite({
      type: 'provider_invocation_started',
      provider: 'grok',
      sessionId: context.sessionId,
    });
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).stdoutBuffer += payload.stripped;
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stderrBuffer += payload.stripped;
    this.reportGatewayFailureIfPresent(payload.stripped, context);
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const acpUpdate = event.method === 'session/update' ? event.params?.update : null;
    if (acpUpdate && typeof acpUpdate === 'object') {
      return this.handleAcpUpdate(acpUpdate, context);
    }

    const eventType = typeof event.type === 'string' ? event.type : '';
    if (eventType === 'available_commands' || eventType === 'usage') {
      return { handled: true };
    }

    if (eventType === 'thought' && typeof event.data === 'string') {
      const state = this.ensureStreamState(context.sessionId);
      state.thought += event.data;
      context.appendAssistantOutput(event.data);
      this.writeLiveDelta(context, event.data);
      return { handled: true, suppressDefault: true };
    }

    if (eventType === 'text' && typeof event.data === 'string') {
      const state = this.ensureStreamState(context.sessionId);
      if (state.thought) {
        this.persistThoughtCard(context, state);
      }
      state.text += event.data;
      context.appendAssistantOutput(event.data);
      this.writeLiveDelta(context, event.data);
      return { handled: true, suppressDefault: true };
    }

    if (eventType === 'error') {
      const errorMessage =
        typeof event.message === 'string' ? event.message : JSON.stringify(event.message ?? event);
      this.reportGatewayFailureIfPresent(errorMessage, context);
      const runtime = this.getRuntime(context);
      if (runtime.gatewayFailureReported || runtime.pendingGatewayFailure) {
        return { handled: true };
      }
      const normalized = errorMessage.toLowerCase();
      const isQuota =
        normalized.includes('usage limit') ||
        normalized.includes('quota') ||
        normalized.includes('rate limit') ||
        normalized.includes('too many requests') ||
        /\b429\b/.test(normalized);
      context.safeWrite({
        type: isQuota ? 'provider_quota_exceeded' : 'provider_error',
        provider: 'grok',
        message: isQuota
          ? `⚠️ **Grok Usage Limit Reached**\n\n${errorMessage}`
          : `⚠️ **Grok Error**\n\n${errorMessage}`,
        details: { error: errorMessage },
        sessionId: context.sessionId,
      });
      return { handled: true };
    }

    if (
      eventType === 'tool_call' ||
      eventType === 'tool_use' ||
      eventType === 'mcp_tool' ||
      eventType === 'tool'
    ) {
      void mirrorProviderReadTool({
        context,
        provider: 'grok',
        toolName:
          event.name ?? event.toolName ?? event.tool_name ?? event.tool ?? event.function?.name,
        toolInput:
          event.arguments ??
          event.rawInput ??
          event.input ??
          event.args ??
          event.function?.arguments,
        toolUseId: event.id ?? event.toolCallId ?? event.tool_use_id ?? event.call_id,
      });
      this.flushPendingAssistantMessage(context);
      return { handled: true };
    }

    if (eventType === 'end' || eventType === 'result') {
      this.finalizeStreamState(context.sessionId, context, { clear: true });
      this.getRuntime(context).deliveredResponse = true;
      return { handled: true };
    }

    return null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    this.finalizeStreamState(context.sessionId, context, { clear: true });
    const runtime = this.getRuntime(context);
    runtime.stopUnifiedLogWatch?.();
    runtime.stopUnifiedLogWatch = undefined;
    if (runtime.deliveredResponse) {
      return undefined;
    }
    const assistantOutput = context.getAssistantOutput()?.trim();
    if (assistantOutput) {
      return undefined;
    }
    const stderr = runtime.stderrBuffer.trim();
    if (stderr.toLowerCase().includes('not signed in')) {
      return {
        providerEvent: {
          type: 'provider_error',
          message: 'Grok is not signed in. Run Grok login or set XAI_API_KEY.',
        },
      };
    }
    const gatewayFailure =
      runtime.pendingGatewayFailure ??
      extractGrokGatewayFailure(runtime.stderrBuffer) ??
      (runtime.gatewayFailureReported ? 'Grok is temporarily unavailable (HTTP 502).' : null);
    if (gatewayFailure) {
      return {
        providerEvent: {
          type: 'provider_error',
          message: gatewayFailure,
          details: {
            error: gatewayFailure,
            status: parseGrokApiErrorStatus(gatewayFailure) ?? 502,
          },
        },
      };
    }
    if (context.exitSignal) {
      return undefined;
    }
    return {
      providerEvent: {
        type: 'provider_error',
        message: 'Grok exited without a response.',
        details: { error: 'Grok exited without a response' },
      },
    };
  }

  private reportGatewayFailureIfPresent(chunk: string, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    if (runtime.gatewayFailureReported) {
      return;
    }
    const exhausted = extractExhaustedGrokGatewayFailureFromUnifiedLog(chunk);
    const retrying = parseGrokUnifiedInferenceRetry(chunk);
    const stderrFailure = extractGrokGatewayFailure(chunk);
    if (retrying && !retrying.retriesExhausted) {
      runtime.pendingGatewayFailure = retrying.reason;
      return;
    }
    if (stderrFailure && !exhausted) {
      // Grok CLI retries 5xx in-process. Do not abort or fail over on the first 502.
      runtime.pendingGatewayFailure = stderrFailure;
      return;
    }
    const failure = exhausted ?? stderrFailure;
    if (!failure) {
      return;
    }
    runtime.gatewayFailureReported = true;
    runtime.pendingGatewayFailure = failure;
    context.safeWrite({
      type: 'provider_error',
      provider: 'grok',
      message: failure,
      details: { error: failure, status: parseGrokApiErrorStatus(failure) ?? 502 },
      sessionId: context.sessionId,
    });
    context.requestAbortDueToToolError('grok_gateway');
  }

  private startUnifiedLogWatch(context: AdapterInvocationContext): () => void {
    const logPath = path.join(context.sessionPath, '.grok-home', 'logs', 'unified.jsonl');
    let offset = 0;
    try {
      offset = fs.statSync(logPath).size;
    } catch {
      offset = 0;
    }
    let stopped = false;
    const poll = () => {
      if (stopped || this.getRuntime(context).gatewayFailureReported) {
        return;
      }
      try {
        const size = fs.statSync(logPath).size;
        if (size < offset) {
          offset = 0;
        }
        if (size <= offset) {
          return;
        }
        const fd = fs.openSync(logPath, 'r');
        try {
          const toRead = Math.min(size - offset, GROK_UNIFIED_LOG_READ_CHUNK_BYTES);
          const buffer = Buffer.alloc(toRead);
          const bytesRead = fs.readSync(fd, buffer, 0, toRead, offset);
          offset += bytesRead;
          const chunk = buffer.toString('utf8', 0, bytesRead);
          if (
            extractGrokGatewayFailureFromUnifiedLog(chunk) ||
            parseGrokUnifiedInferenceRetry(chunk)
          ) {
            this.reportGatewayFailureIfPresent(chunk, context);
          }
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // The log file is created after spawn; keep polling until the process exits.
      }
    };
    const timer = setInterval(poll, GROK_UNIFIED_LOG_POLL_MS);
    timer.unref?.();
    poll();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private handleAcpUpdate(
    update: Record<string, unknown>,
    context: AdapterInvocationContext
  ): StreamEventResult {
    const sessionUpdate = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
    const content =
      update.content && typeof update.content === 'object'
        ? (update.content as Record<string, unknown>)
        : null;
    const text =
      content && typeof content.text === 'string'
        ? content.text
        : typeof update.text === 'string'
          ? update.text
          : '';

    if (sessionUpdate === 'agent_message_chunk' && text) {
      const state = this.ensureStreamState(context.sessionId);
      if (state.thought) {
        this.persistThoughtCard(context, state);
      }
      state.text += text;
      context.appendAssistantOutput(text);
      this.writeLiveDelta(context, text);
      return { handled: true, suppressDefault: true };
    }

    if (sessionUpdate === 'agent_thought_chunk' && text) {
      const state = this.ensureStreamState(context.sessionId);
      state.thought += text;
      context.appendAssistantOutput(text);
      this.writeLiveDelta(context, text);
      return { handled: true, suppressDefault: true };
    }

    if (sessionUpdate === 'tool_call' || sessionUpdate === 'tool_call_update') {
      void mirrorProviderReadTool({
        context,
        provider: 'grok',
        toolName:
          (typeof update.title === 'string' && update.title) ||
          (typeof update.toolName === 'string' && update.toolName) ||
          undefined,
        toolInput: (update.rawInput ?? update.input) as
          | Record<string, unknown>
          | string
          | undefined,
        toolUseId: typeof update.toolCallId === 'string' ? update.toolCallId : undefined,
      });
      this.flushPendingAssistantMessage(context);
      return { handled: true };
    }

    return { handled: true };
  }

  private getRuntime(context: AdapterInvocationContext): GrokInvocationRuntime {
    const key = 'grokRuntime';
    let runtime = context.runtimeState[key] as GrokInvocationRuntime | undefined;
    if (!runtime) {
      runtime = {
        stdoutBuffer: '',
        stderrBuffer: '',
        deliveredResponse: false,
        gatewayFailureReported: false,
        pendingGatewayFailure: null,
      };
      context.runtimeState[key] = runtime;
    }
    runtime.pendingGatewayFailure ??= null;
    return runtime;
  }

  private ensureStreamState(sessionId: string): GrokStreamState {
    let state = this.streamSessions.get(sessionId);
    if (!state) {
      state = { text: '', thought: '', logged: false };
      this.streamSessions.set(sessionId, state);
    }
    return state;
  }

  private flushPendingAssistantMessage(context: AdapterInvocationContext): void {
    this.finalizeStreamState(context.sessionId, context, { clear: false });
  }

  private writeLiveDelta(context: AdapterInvocationContext, delta: string): void {
    if (!delta) {
      return;
    }
    context.safeWrite({
      type: 'text_delta',
      delta,
      sessionId: context.sessionId,
    });
  }

  private persistThoughtCard(
    context: StreamEventContext | AdapterInvocationContext,
    state: GrokStreamState
  ): void {
    const thought = state.thought.trim();
    if (!thought) {
      state.thought = '';
      return;
    }
    context.logAssistantMessage(thought, {
      metadata: { messageType: 'thought', isReasoning: true, provider: 'grok' },
    });
    context.safeWrite({
      type: 'message_added',
      message: {
        role: 'assistant',
        content: thought,
        isReasoning: true,
        messageType: 'thought',
        timestamp: new Date(),
        metadata: { messageType: 'thought', isReasoning: true, provider: 'grok' },
      },
    });
    state.thought = '';
  }

  private finalizeStreamState(
    sessionId: string,
    context: StreamEventContext | AdapterInvocationContext,
    options: { clear?: boolean } = {}
  ): void {
    const state = this.streamSessions.get(sessionId);
    if (!state) {
      return;
    }

    this.persistThoughtCard(context, state);

    const trimmed = state.text.trim();
    if (trimmed && !state.logged) {
      context.logAssistantMessage(trimmed, {
        metadata: { provider: 'grok' },
      });
      context.safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          id: `grok-${Date.now()}`,
          createdAt: new Date().toISOString(),
          metadata: { provider: 'grok' },
        },
      });
      state.logged = true;
    }

    state.text = '';
    state.thought = '';
    if (options.clear) {
      this.streamSessions.delete(sessionId);
    }
  }
}
