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
      const expiresAt = (value as { expires_at?: unknown }).expires_at;
      if (typeof expiresAt !== 'string') {
        continue;
      }
      const expiryMs = Date.parse(expiresAt);
      if (!Number.isFinite(expiryMs)) {
        continue;
      }
      latest = latest == null ? expiryMs : Math.max(latest, expiryMs);
    }
    return latest;
  } catch {
    return null;
  }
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
    return expiryMs == null || expiryMs > now;
  });
  const pool = unexpired.length > 0 ? unexpired : existing;
  return [...pool].sort(
    (left, right) => (parseGrokAuthExpiryMs(right) ?? 0) - (parseGrokAuthExpiryMs(left) ?? 0)
  )[0];
};

function resolveSessionGrokHome(sessionPath: string): string {
  return path.join(sessionPath, '.grok-home');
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

export const resolveGrokAglitProxyConfig = (
  _env?: Record<string, string | undefined> | NodeJS.ProcessEnv | null
): GrokAglitProxyConfig | null => {
  // The Aglit public models proxy is Codex-backed. Pointing Grok CLI at it deletes grok.com
  // OIDC, 404/403s the turn, and surfaces as "Grok is not signed in" even when a valid
  // grok.com session exists. Grok always uses grok.com OIDC.
  return null;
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

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string,
    context?: PrepareSessionContext
  ): void {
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
    const hostGrokHome = path.join(os.homedir(), '.grok');
    const appGrokHome = PathManager.getGrokHomeDir();
    const seedSources = [appGrokHome, hostGrokHome];
    const sourceAuth = pickGrokAuthSource(seedSources);
    if (sourceAuth) {
      try {
        if (copyAuthFile(sourceAuth, destAuth, { overwrite: true })) {
          console.log(`✅ [GrokAdapter] Seeded Grok auth from ${sourceAuth}`);
        }
      } catch (error) {
        console.warn(`⚠️ [GrokAdapter] Failed to seed auth from ${sourceAuth}:`, error);
      }
      const appAuth = path.join(appGrokHome, 'auth.json');
      if (path.resolve(sourceAuth) !== path.resolve(appAuth)) {
        const appExpiryMs = parseGrokAuthExpiryMs(appAuth);
        if (appExpiryMs == null || appExpiryMs <= Date.now()) {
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
    runtime.stdoutBuffer = '';
    runtime.stderrBuffer = '';
    runtime.deliveredResponse = false;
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
    this.getRuntime(context).stderrBuffer += payload.stripped;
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
      return { handled: true, suppressDefault: true };
    }

    if (eventType === 'text' && typeof event.data === 'string') {
      const state = this.ensureStreamState(context.sessionId);
      if (state.thought) {
        this.persistThoughtCard(context, state);
      }
      state.text += event.data;
      context.appendAssistantOutput(event.data);
      return { handled: true, suppressDefault: true };
    }

    if (eventType === 'error') {
      const errorMessage =
        typeof event.message === 'string' ? event.message : JSON.stringify(event.message ?? event);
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
    return undefined;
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
      return { handled: true, suppressDefault: true };
    }

    if (sessionUpdate === 'agent_thought_chunk' && text) {
      const state = this.ensureStreamState(context.sessionId);
      state.thought += text;
      context.appendAssistantOutput(text);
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
      };
      context.runtimeState[key] = runtime;
    }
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
        metadata: { messageType: 'thought', isReasoning: true, provider: 'grok' },
      });
      context.safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          id: `grok-${Date.now()}`,
          createdAt: new Date().toISOString(),
          isReasoning: true,
          messageType: 'thought',
          metadata: { messageType: 'thought', isReasoning: true, provider: 'grok' },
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
