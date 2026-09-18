import type { AgentConfig } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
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
  StreamEventResult,
} from './base-adapter';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';

const DEFAULT_PUBLIC_MODELS_URL = 'https://app.aglit.ai/api/models/v1';
const MCP_NO_TIMEOUT_SEC = Math.floor(2147483647 / 1000);
const MCP_NO_TIMEOUT_MS = String(2147483647);

export const HERMES_DISABLED_NATIVE_TOOLSETS = [
  'browser',
  'clarify',
  'code_execution',
  'computer_use',
  'cronjob',
  'delegation',
  'file',
  'homeassistant',
  'image_gen',
  'kanban',
  'memory',
  'messaging',
  'search',
  'session_search',
  'terminal',
  'todo',
  'tts',
  'video_gen',
  'vision',
  'web',
] as const;

type HermesStreamState = {
  text: string;
  thought: string;
  logged: boolean;
};

type HermesInvocationRuntime = {
  stdoutBuffer: string;
  stderrBuffer: string;
  deliveredResponse: boolean;
};

export type HermesInferenceEndpoint = {
  publicUrl: string;
  requestUrl: string;
  token: string;
  usesDeviceSigning: boolean;
};

const grokBaseUrlFromLocalSignedProxy = (localCodexBaseUrl: string): string =>
  localCodexBaseUrl
    .trim()
    .replace(/\/backend-api\/codex\/?$/i, '/v1')
    .replace(/\/+$/, '');

export const resolveHermesInferenceEndpoint = (
  env?: Record<string, string | undefined> | NodeJS.ProcessEnv | null
): HermesInferenceEndpoint | null => {
  const publicUrl = (
    env?.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL?.trim() || DEFAULT_PUBLIC_MODELS_URL
  ).replace(/\/+$/, '');
  const localBaseUrl = env?.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
  if (localBaseUrl) {
    return {
      publicUrl,
      requestUrl: grokBaseUrlFromLocalSignedProxy(localBaseUrl),
      token: env?.AGLIT_PROXY_DUMMY_TOKEN?.trim() || 'local-signed-proxy',
      usesDeviceSigning: true,
    };
  }
  const publicToken = env?.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
  if (!publicToken) {
    return null;
  }
  return {
    publicUrl,
    requestUrl: publicUrl,
    token: publicToken,
    usesDeviceSigning: false,
  };
};

export const resolveSessionHermesHome = (sessionPath: string): string =>
  path.join(sessionPath, '.hermes-home');

export const generateHermesMcpServerName = (agentId: string): string =>
  `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

const yamlString = (value: string): string => JSON.stringify(value);

const writeFile = (target: string, content: string, mode = 0o600): void => {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, content, { encoding: 'utf8', mode });
};

export const parseHermesFallbackRoutes = (
  value?: string
): { model: string; format: 'responses' | 'chat_completions'; provider?: string }[] => {
  if (!value?.trim()) return [];
  const routes: unknown = JSON.parse(value);
  if (
    !Array.isArray(routes) ||
    !routes.every(
      route =>
        route &&
        typeof route.model === 'string' &&
        route.model.trim() &&
        ['responses', 'chat_completions'].includes(route.format) &&
        (route.provider === undefined ||
          (typeof route.provider === 'string' && route.provider.trim()))
    )
  ) {
    throw new Error(
      'AGLIT_HERMES_FALLBACK_ROUTES_JSON requires model and explicit format for each route'
    );
  }
  return routes;
};

export const buildHermesConfigYaml = (options: {
  agentId: string;
  sessionId: string;
  model: string;
  endpoint: HermesInferenceEndpoint;
  mcpCommand: string;
  mcpArgs: string[];
  mcpEnv: Record<string, string>;
  disableNativeTools?: boolean;
  runtimeProvider?: string;
  inferenceFormat?: 'responses' | 'chat_completions';
  contextLength?: number;
  fallbackRoutes?: { model: string; format: 'responses' | 'chat_completions'; provider?: string }[];
}): string => {
  const serverName = generateHermesMcpServerName(options.agentId);
  const transport = (format: 'responses' | 'chat_completions') =>
    format === 'responses' ? 'codex_responses' : 'openai_chat';
  const routes = [
    { model: options.model, format: options.inferenceFormat || 'responses' },
    ...(options.fallbackRoutes || []),
  ];
  const providerYaml = routes
    .map(
      (route, index) => `  aglit-route-${index}:
    base_url: ${yamlString(options.endpoint.requestUrl)}
    key_env: OPENAI_API_KEY
    discover_models: false
    transport: ${transport(route.format)}
    default_model: ${yamlString(route.model)}`
    )
    .join('\n');
  const fallbackYaml = routes
    .slice(1)
    .map(
      (route, index) => `  - provider: aglit-route-${index + 1}
    model: ${yamlString(route.model)}
    base_url: ${yamlString(options.endpoint.requestUrl)}
    key_env: OPENAI_API_KEY`
    )
    .join('\n');
  const disabled = options.disableNativeTools === false ? [] : [...HERMES_DISABLED_NATIVE_TOOLSETS];
  const envLines = Object.entries(options.mcpEnv)
    .filter(([, value]) => value)
    .map(([key, value]) => `        ${key}: ${yamlString(value)}`)
    .join('\n');
  const mcpArgsYaml = options.mcpArgs.map(arg => `      - ${yamlString(arg)}`).join('\n');
  const disabledYaml = disabled.map(name => `    - ${name}`).join('\n');
  return `# Endpoint is OPENAI_BASE_URL in .env (${options.endpoint.requestUrl} → ${options.endpoint.publicUrl})
model:
  default: ${yamlString(options.model)}
  provider: aglit-route-0
  base_url: ${yamlString(options.endpoint.requestUrl)}
  supports_vision: true
  context_length: ${options.contextLength || 128000}
  # This gateway is not Ollama. Skip local-server discovery requests.
  ollama_num_ctx: 0

providers:
${providerYaml}

# OAuth pools belong to Aglit's gateway, not this employee's Hermes instance.
# Use Hermes's supported inventory exclusions to avoid native credential refresh.
model_catalog:
  excluded_providers:
    - copilot
    - copilot-acp
    - openai-codex
    - anthropic
    - gemini
    - nous
    - qwen-oauth
    - xai-oauth
    - minimax-oauth

# Aglit owns visible chat titles; avoid a second background inference request.
auxiliary:
  title_generation:
    enabled: false

plugins:
  enabled: []

fallback_providers:
${fallbackYaml || '  []'}

agent:
  max_turns: 500
  environment_probe: false
  disabled_toolsets:
${disabledYaml || '    []'}

tools:
  tool_search:
    enabled: on
    listing: auto
    listing_max_tokens: 2000

approvals:
  mode: off

display:
  interface: cli

platform_toolsets:
  cli:
    - mcp-${serverName}

mcp_servers:
  ${serverName}:
    command: ${yamlString(options.mcpCommand)}
    args:
${mcpArgsYaml}
    timeout: ${MCP_NO_TIMEOUT_SEC}
    connect_timeout: 60
    sampling:
      enabled: false
    elicitation:
      enabled: true
      timeout: ${MCP_NO_TIMEOUT_SEC}
${
  envLines
    ? `    env:
${envLines}
`
    : ''
}
`;
};

export class HermesAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'hermes';
  readonly displayName = 'Hermes';

  private readonly streamSessions = new Map<string, HermesStreamState>();

  isPaidPlan(): boolean {
    return true;
  }

  getPlanInfo() {
    return {
      isPaidPlan: true,
      planLabel: 'aglit-model-proxy',
      priority: 40,
      source: 'hermes:aglit',
    };
  }

  generateServerName(agentId: string): string {
    return generateHermesMcpServerName(agentId);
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
      'HERMES MCP:',
      '- Use Aglit MCP tools for terminal, file, browser, desktop, memory, and employee/task actions. Do not use Hermes-native terminal, file, browser, or memory tools.',
      '- In visible reasoning, progress updates and tool reasons, describe the action and purpose in plain language. Do not expose tool IDs, MCP names or schema-loading steps unless the user asks for implementation details. Use exact MCP names only in tool calls.',
      '- Call p1_* tools by their MCP names. Approvals happen in Aglit; wait for those tool results instead of retrying.',
      ...(hasP1FileTool
        ? [
            'VISION:',
            '- Read local images with p1_file action="view" so the UI can mirror the read.',
            '- Then inspect the returned path/pixels. Do not call Hermes vision_analyze.',
          ]
        : []),
      'IMAGE GENERATION:',
      '- Use supported provider-native image generation when available. Do not use browser chatbot custom tools. Verify the generated image with p1_file action="view" and report an exact blocker if native generation is unavailable.',
    ].join('\n');
  }

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    let disableAllTools = false;
    let model: string | undefined;
    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      if (current === '--aglit-disable-tools') {
        disableAllTools = true;
        continue;
      }
      if (current === '--model' && i + 1 < providerArgs.length) {
        model = providerArgs[i + 1];
        i += 1;
        continue;
      }
      if (current.startsWith('--model=')) {
        model = current.slice('--model='.length);
        continue;
      }
      sanitizedProviderArgs.push(current);
    }
    const envModel = (
      process.env.AGLIT_MODEL ||
      process.env.HERMES_INFERENCE_MODEL ||
      process.env.OPENAI_MODEL
    )?.trim();
    const resolvedModel = (model || envModel || '').trim();
    const promptText = prompt?.replace(/\0/g, '') ?? '';
    const continueName =
      typeof options?.hermesContinueName === 'string' && options.hermesContinueName.trim()
        ? options.hermesContinueName.trim()
        : null;
    const isInteractive = typeof prompt === 'undefined' && !continueName;
    const headlessFlags = [
      'chat',
      '--oneshot',
      '--quiet',
      '--format',
      'stream-json',
      '--yolo',
      '--ignore-rules',
      '--source',
      'tool',
      ...(resolvedModel ? ['--model', resolvedModel] : []),
      ...(options?.hermesResumeSessionId
        ? ['--resume', options.hermesResumeSessionId]
        : continueName
          ? ['--continue', continueName, '--create-if-missing']
          : []),
      ...(disableAllTools ? ['--toolsets', ''] : []),
    ];
    const cliArgs =
      isInteractive || !promptText
        ? [...headlessFlags, ...sanitizedProviderArgs]
        : [...headlessFlags, ...sanitizedProviderArgs, '-q', promptText];
    return {
      cliArgs,
      isInteractive,
      interactivePreferred: false,
      sandboxBehavior: 'bypass',
      promptText: isInteractive ? prompt : promptText,
    };
  }

  async getCommandSpec(_nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    return {
      commandExecutable: PathManager.getHermesCliPath(),
      commandArgs: sanitized.cliArgs,
    };
  }

  attachImage(imagePath: string, mimeType: string, sanitized: SanitizedArgs): SanitizedArgs {
    const promptFlag = sanitized.cliArgs.lastIndexOf('-q');
    const insertAt = promptFlag >= 0 ? promptFlag : sanitized.cliArgs.length;
    const cliArgs = [
      ...sanitized.cliArgs.slice(0, insertAt),
      '--image',
      imagePath,
      ...sanitized.cliArgs.slice(insertAt),
    ];
    return {
      ...sanitized,
      cliArgs,
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: sanitized.promptText,
      },
    };
  }

  buildStdinContent(): string | null {
    return null;
  }

  buildConfig(params: ConfigParams): string {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(params.env || {})) {
      if (typeof value === 'string' && value) {
        env[key] = value;
      }
    }
    const endpoint = resolveHermesInferenceEndpoint(env);
    if (!endpoint) {
      throw new Error(
        'Hermes requires the Aglit model proxy (device-signed local signer or public models token).'
      );
    }
    const useDesktopApprovals = env.AGLIT_AUTO_APPROVE_TOOLS !== '1';
    const nodeExecutable = PathManager.getNodeExecutablePathShort();
    const mcpArgs = [
      ...PathManager.getDevMcpStdioLaunchArgs(params.commandPath),
      '--agent-id',
      params.agentId,
      '--session-id',
      params.sessionId,
      '--compressed-tools',
      env.AGLIT_HERMES_COMPRESSED_TOOLS === '0' ? 'false' : 'true',
      ...(useDesktopApprovals ? ['--use-desktop-approvals'] : []),
    ];
    const model = (env.AGLIT_MODEL || env.HERMES_INFERENCE_MODEL || 'gpt-5.6-sol').trim();
    return buildHermesConfigYaml({
      agentId: params.agentId,
      sessionId: params.sessionId,
      model,
      endpoint,
      mcpCommand: nodeExecutable,
      mcpArgs,
      // The MCP process authenticates to the local SDK. Model-proxy credentials
      // belong to the inference client and rotate independently on browser turns.
      mcpEnv: Object.fromEntries(
        Object.entries(env).filter(([key]) => key !== 'AGLIT_PUBLIC_API_ACCESS_TOKEN')
      ),
      disableNativeTools: true,
      contextLength: (() => {
        const configured = Number(env.AGLIT_HERMES_CONTEXT_LENGTH);
        if (
          env.AGLIT_HERMES_CONTEXT_LENGTH &&
          (!Number.isSafeInteger(configured) || configured <= 0)
        ) {
          throw new Error('AGLIT_HERMES_CONTEXT_LENGTH must be a positive integer');
        }
        // A conservative runtime budget, not a claim about the endpoint's maximum.
        // Explicit configuration avoids synchronous /models probes through the signer.
        return configured || 128000;
      })(),
      runtimeProvider: env.AGLIT_HERMES_RUNTIME_PROVIDER || 'openai-codex',
      inferenceFormat:
        env.AGLIT_HERMES_INFERENCE_FORMAT === 'chat_completions' ? 'chat_completions' : 'responses',
      fallbackRoutes: parseHermesFallbackRoutes(env.AGLIT_HERMES_FALLBACK_ROUTES_JSON),
    });
  }

  writeConfigToHost(params: HostConfigParams): void {
    const hermesHome = resolveSessionHermesHome(params.sessionPath);
    fs.mkdirSync(hermesHome, { recursive: true, mode: 0o700 });
    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });
    writeFile(path.join(hermesHome, 'config.yaml'), configContent);
    const endpoint = resolveHermesInferenceEndpoint(params.env);
    if (endpoint) {
      writeFile(
        path.join(hermesHome, '.env'),
        [
          `AGLIT_PUBLIC_MODEL_PROXY_BASE_URL=${endpoint.publicUrl}`,
          `OPENAI_API_KEY=${endpoint.token}`,
          `OPENAI_BASE_URL=${endpoint.requestUrl}`,
          '',
        ].join('\n')
      );
    }
    const runtimePrompt = params.developerInstructions?.trim();
    if (runtimePrompt) {
      writeFile(path.join(hermesHome, 'AGENTS.md'), `${runtimePrompt}\n`);
    }
    console.log(
      `✅ [HermesAdapter] Wrote Hermes config for session ${params.sessionId} at ${hermesHome} public=${endpoint?.publicUrl} hop=${endpoint?.requestUrl} deviceSigning=${endpoint?.usesDeviceSigning}`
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
    const hermesHome = resolveSessionHermesHome(context.sessionPath);
    const hostHomeDir = os.homedir();
    fs.mkdirSync(hermesHome, { recursive: true, mode: 0o700 });
    const env: Record<string, string> = {
      NODE_ENV: PathManager.isDevMode() ? 'development' : 'production',
      HERMES_HOME: hermesHome,
      TIRITH_ENABLED: 'false',
      HERMES_SESSION_PATH: context.sessionPath,
      HERMES_SESSION_ID: context.sessionId,
      HOME: hostHomeDir,
      ORIG_HOME: hostHomeDir,
      AGLIT_ENABLE_MCP_FILE_LOG: '1',
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_SDK_ALLOW_SOCKET_FALLBACK: '1',
      AGLIT_SDK_TRANSPORT: 'http',
      AGLIT_SDK_HTTP_BASE_URL: localSdkHttpBaseUrl,
      SERVER_PORT: serverPort,
      MCP_TIMEOUT: MCP_NO_TIMEOUT_MS,
      MCP_TOOL_TIMEOUT: MCP_NO_TIMEOUT_MS,
      AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: DEFAULT_PUBLIC_MODELS_URL,
    };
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
    _context?: PrepareSessionContext
  ): Promise<void> {
    const hermesHome = resolveSessionHermesHome(sessionPath);
    fs.mkdirSync(hermesHome, { recursive: true, mode: 0o700 });
    console.log(
      `[HermesAdapter] Preparing session for agent ${agentId} (${sessionId}) cwd=${workingDirectory} home=${hermesHome}`
    );
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stdoutBuffer = '';
    runtime.stderrBuffer = '';
    runtime.deliveredResponse = false;
    this.streamSessions.delete(context.sessionId);
    context.safeWrite({
      type: 'provider_invocation_started',
      provider: 'hermes',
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
    const eventType = typeof event.type === 'string' ? event.type : '';
    if (eventType === 'system') {
      return { handled: true };
    }
    const textDelta =
      eventType === 'text'
        ? typeof event.text === 'string'
          ? event.text
          : typeof event.data === 'string'
            ? event.data
            : ''
        : '';
    if (eventType === 'text' && textDelta) {
      const state = this.ensureStreamState(context.sessionId);
      state.text += textDelta;
      context.appendAssistantOutput(textDelta);
      context.safeWrite({
        type: 'stream',
        sessionId: context.sessionId,
        data: textDelta,
      });
      return { handled: true, suppressDefault: true };
    }
    if (
      eventType === 'tool_use' ||
      eventType === 'tool_call' ||
      eventType === 'mcp_tool' ||
      eventType === 'tool'
    ) {
      void mirrorProviderReadTool({
        context,
        provider: 'hermes',
        toolName:
          event.name ?? event.toolName ?? event.tool_name ?? event.tool ?? event.function?.name,
        toolInput:
          event.input ??
          event.arguments ??
          event.rawInput ??
          event.args ??
          event.function?.arguments,
        toolUseId: event.id ?? event.toolCallId ?? event.tool_use_id ?? event.call_id,
      });
      return { handled: true };
    }
    if (eventType === 'tool_result') {
      return { handled: true };
    }
    if (eventType === 'result') {
      this.getRuntime(context).deliveredResponse = true;
      const finalText = typeof event.text === 'string' ? event.text : '';
      if (finalText) {
        const state = this.ensureStreamState(context.sessionId);
        if (!state.text) {
          state.text = finalText;
          context.appendAssistantOutput(finalText);
          context.safeWrite({
            type: 'stream',
            sessionId: context.sessionId,
            data: finalText,
          });
        }
      }
      if (event.error) {
        const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
        context.safeWrite({
          type: 'provider_error',
          provider: 'hermes',
          message,
          details: { error: message },
          sessionId: context.sessionId,
        });
      }
      this.finalizeStreamState(context.sessionId, context, { clear: true });
      return { handled: true, suppressDefault: true };
    }
    return null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    this.finalizeStreamState(context.sessionId, context, { clear: true });
    const runtime = this.getRuntime(context);
    if (runtime.deliveredResponse || context.getAssistantOutput()?.trim()) {
      return undefined;
    }
    if (context.exitSignal) {
      return undefined;
    }
    const stderr = runtime.stderrBuffer.trim();
    return {
      providerEvent: {
        type: 'provider_error',
        message: stderr || 'Hermes exited without a response.',
        details: { error: stderr || 'Hermes exited without a response' },
      },
    };
  }

  private getRuntime(context: AdapterInvocationContext): HermesInvocationRuntime {
    const key = 'hermesRuntime';
    let runtime = context.runtimeState[key] as HermesInvocationRuntime | undefined;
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

  private ensureStreamState(sessionId: string): HermesStreamState {
    let state = this.streamSessions.get(sessionId);
    if (!state) {
      state = { text: '', thought: '', logged: false };
      this.streamSessions.set(sessionId, state);
    }
    return state;
  }

  private finalizeStreamState(
    sessionId: string,
    context: AdapterInvocationContext,
    options: { clear: boolean }
  ): void {
    const state = this.streamSessions.get(sessionId);
    if (state && state.text && !state.logged) {
      context.logAssistantMessage(state.text);
      state.logged = true;
    }
    if (options.clear) {
      this.streamSessions.delete(sessionId);
    }
  }
}
