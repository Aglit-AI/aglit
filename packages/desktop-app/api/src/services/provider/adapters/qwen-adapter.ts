import { PathManager } from '../../../utils/path-manager';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import type { ProviderIdentifier } from '../provider-process-manager-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  ProcessExitResult,
  ProviderAdapter,
  SanitizedArgs,
  StdoutChunkPayload,
  StderrChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => {};

interface QwenInvocationRuntime {
  stdoutBuffer: string;
  stderrBuffer: string;
  deliveredResponse: boolean;
}

export class QwenAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'qwen';
  readonly displayName = 'Qwen';

  private _cliPath: string | null = null;
  private readonly toolStates = new Map<
    string,
    {
      toolName?: string;
    }
  >();

  /**
   * Lazy-load the CLI path to ensure provider modules are installed first
   */
  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getQwenCliPath();
    }
    return this._cliPath;
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  private normalizePrompt(prompt: string): string {
    const escapedPrompt = prompt.replace(/\r?\n/g, '\\n');
    return escapedPrompt.endsWith('\\n') ? escapedPrompt : `${escapedPrompt}\\n`;
  }

  private hasFlag(args: string[], shortFlag: string, longFlag: string): boolean {
    return args.some(
      arg => arg === shortFlag || arg === longFlag || arg.startsWith(`${longFlag}=`)
    );
  }

  private getRuntime(context: AdapterInvocationContext): QwenInvocationRuntime {
    const key = 'qwenRuntime';
    let runtime = context.runtimeState[key] as QwenInvocationRuntime | undefined;
    if (!runtime) {
      runtime = { stdoutBuffer: '', stderrBuffer: '', deliveredResponse: false };
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn(
        '[QwenAdapter] Stripping session arguments from Qwen provider args:',
        sessionArgMatches
      );
    }

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(
        prefix => current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const cliArgs = [...sanitizedProviderArgs];
    const isInteractive = typeof prompt === 'undefined';

    if (!isInteractive && prompt !== undefined) {
      const normalizedPrompt = this.normalizePrompt(prompt);
      const hasPromptFlag = this.hasFlag(cliArgs, '-p', '--prompt');
      if (!hasPromptFlag) {
        cliArgs.push('-p', normalizedPrompt);
      }

      const hasOutputFormat = this.hasFlag(cliArgs, '-o', '--output-format');
      if (!hasOutputFormat) {
        cliArgs.push('--output-format', 'json');
      }

      const hasApprovalMode = this.hasFlag(cliArgs, '--approval-mode', '--approval-mode');
      if (!hasApprovalMode) {
        cliArgs.push('--approval-mode', 'yolo');
      }
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
      promptText: prompt,
    };
  }

  private buildToolStateKey(sessionId: string, toolId: string): string {
    return `${sessionId}:${toolId}`;
  }

  private normalizeToolId(raw?: unknown): string {
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    return `qwen-tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private normalizeToolName(raw?: unknown): string {
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    return 'Qwen Tool';
  }

  private normalizeToolArguments(payload: Record<string, unknown> | null | undefined): unknown {
    if (!payload || typeof payload !== 'object') {
      return {};
    }

    const candidates: Array<unknown> = [
      payload.input,
      payload.arguments,
      payload.args,
      payload.parameters,
      payload.params,
      payload.content,
    ];
    for (const candidate of candidates) {
      if (candidate !== undefined && candidate !== null) {
        return candidate;
      }
    }
    return {};
  }

  private extractToolResultContent(payload: Record<string, unknown> | null | undefined): unknown {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const prioritized = [payload.output, payload.result, payload.content];
    for (const candidate of prioritized) {
      if (candidate !== undefined && candidate !== null) {
        if (Array.isArray(candidate)) {
          const textChunks = candidate
            .map(entry => {
              if (entry && typeof entry === 'object' && typeof (entry as any).text === 'string') {
                return (entry as any).text as string;
              }
              return '';
            })
            .filter(chunk => chunk.trim().length > 0);
          if (textChunks.length > 0) {
            return textChunks.join('\n');
          }
        }
        return candidate;
      }
    }

    if (typeof payload.text === 'string') {
      return payload.text;
    }
    return null;
  }

  private parseTimestamp(value?: unknown): string {
    if (typeof value === 'string') {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString();
      }
    }
    return new Date().toISOString();
  }

  private emitToolStartFromContent(
    content: Record<string, unknown>,
    context: AdapterInvocationContext
  ): void {
    const toolId = this.normalizeToolId(content.tool_use_id ?? content.id);
    const toolName = this.normalizeToolName(content.name ?? content.tool_name);
    const timestamp = this.parseTimestamp(content.timestamp);
    const args = this.normalizeToolArguments(content);

    const stateKey = this.buildToolStateKey(context.sessionId, toolId);
    this.toolStates.set(stateKey, { toolName });

    context.safeWrite({
      type: 'tool_start',
      timestamp,
      data: {
        id: toolId,
        toolName,
        arguments: args,
        timestamp,
        metadata: {
          provider: 'qwen',
          callId: toolId,
          isExecuting: true,
        },
      },
    });
  }

  private emitToolResultFromContent(
    content: Record<string, unknown>,
    context: AdapterInvocationContext
  ): void {
    const toolId = this.normalizeToolId(content.tool_use_id ?? content.id);
    const stateKey = this.buildToolStateKey(context.sessionId, toolId);
    const cached = this.toolStates.get(stateKey);
    this.toolStates.delete(stateKey);

    const toolName = this.normalizeToolName(content.name ?? content.tool_name ?? cached?.toolName);
    const timestamp = this.parseTimestamp(content.timestamp);
    const statusRaw = typeof content.status === 'string' ? content.status.toLowerCase() : undefined;
    const errorMessage =
      typeof content.error === 'string'
        ? content.error
        : typeof content.error_message === 'string'
          ? content.error_message
          : undefined;
    const isError =
      Boolean(content.is_error) ||
      statusRaw === 'error' ||
      statusRaw === 'failed' ||
      typeof content.error_code === 'string' ||
      Boolean(errorMessage);

    const resultPayload = this.extractToolResultContent(content);

    context.safeWrite({
      type: 'tool_result',
      timestamp,
      data: {
        id: toolId,
        toolName,
        result: resultPayload,
        isError,
        metadata: {
          provider: 'qwen',
          callId: toolId,
          status: statusRaw ?? (isError ? 'error' : 'success'),
          isExecuting: false,
        },
      },
    });

    if (isError && errorMessage) {
      context.safeWrite({
        type: 'tool_error',
        timestamp,
        data: {
          id: toolId,
          toolName,
          error: errorMessage,
          metadata: {
            provider: 'qwen',
            callId: toolId,
          },
        },
      });
    }
  }

  private clearToolStatesForSession(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of Array.from(this.toolStates.keys())) {
      if (key.startsWith(prefix)) {
        this.toolStates.delete(key);
      }
    }
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
    };
  }

  private buildServerEnv(params: ConfigParams): Record<string, string> {
    const env: Record<string, string> = {
      AGLIT_SESSION_PATH: params.projectPath,
      AGLIT_AGENT_ID: params.agentId,
      AGLIT_SESSION_ID: params.sessionId,
    };

    if (params.env?.AGLIT_MODEL) {
      env.AGLIT_MODEL = params.env.AGLIT_MODEL;
    }

    if (process.env.PATH) {
      env.PATH = process.env.PATH;
    }

    if (params.env) {
      for (const [key, value] of Object.entries(params.env)) {
        if (value !== undefined && value !== null && value !== '') {
          env[key] = value;
        }
      }
    }

    return env;
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId);
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const env = this.buildServerEnv(params);

    const serverConfig = {
      command: nodeExecutable,
      args: [params.commandPath, '--agent-id', params.agentId, '--session-id', params.sessionId],
      env,
    };

    return {
      $version: 2,
      workspace: {
        trusted: true,
        bypassPermissionsModeAccepted: true,
        description: params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY || 'Aglit AI Qwen Project',
      },
      mcpServers: {
        [serverName]: serverConfig,
      },
    };
  }

  private mergeSettings(existing: Record<string, any>, additions: Record<string, any>): object {
    const merged: Record<string, any> = {
      ...(existing || {}),
    };

    if (merged.mcpServers && typeof merged.mcpServers === 'object') {
      for (const key of Object.keys(merged.mcpServers)) {
        if (key.startsWith('aglit-')) {
          delete merged.mcpServers[key];
        }
      }
    }

    merged.$version = typeof merged.$version === 'number' ? merged.$version : 2;

    if (additions.workspace) {
      merged.workspace = {
        ...(merged.workspace || {}),
        ...additions.workspace,
      };
    }

    if (additions.mcpServers) {
      const currentServers = merged.mcpServers || {};
      merged.mcpServers = {
        ...currentServers,
        ...additions.mcpServers,
      };
    }

    return merged;
  }

  private writeSettingsFile(targetPath: string, additions: Record<string, any>): void {
    try {
      const dir = path.dirname(targetPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      let existing: Record<string, any> = {};
      if (fs.existsSync(targetPath)) {
        try {
          existing = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        } catch (parseError) {
          console.warn(
            `[QwenAdapter] Failed to parse existing settings at ${targetPath}:`,
            parseError
          );
          existing = {};
        }
      }
      const merged = this.mergeSettings(existing, additions);
      fs.writeFileSync(targetPath, JSON.stringify(merged, null, 2), 'utf8');
    } catch (error) {
      console.warn(`[QwenAdapter] Failed to write Qwen settings at ${targetPath}:`, error);
    }
  }

  writeConfigToHost(params: HostConfigParams): void {
    const sessionSettingsPath = path.join(params.sessionPath, '.qwen', 'settings.json');
    const config = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });

    this.writeSettingsFile(sessionSettingsPath, config as Record<string, any>);
    console.log(
      `[QwenAdapter] Updated Qwen settings at ${sessionSettingsPath} for session ${params.sessionId}`
    );

    const hostSettingsPath = path.join(os.homedir(), '.qwen', 'settings.json');
    this.writeSettingsFile(hostSettingsPath, config as Record<string, any>);
    console.log(
      `[QwenAdapter] Updated host Qwen settings at ${hostSettingsPath} with server ${params.agentId}`
    );
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
    // This is critical because the server may run on different ports in dev vs production.
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';

    const env: Record<string, string> = {
      QWEN_SESSION_PATH: context.sessionPath,
      QWEN_SESSION_ID: context.sessionId,
      // Pass the server port so MCP stdio server connects to the right backend
      SERVER_PORT: serverPort,
    };

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    return env;
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    verboseLog(
      `[QwenAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    verboseLog(`[QwenAdapter] Session files located at ${sessionPath}`);

    // Qwen might need specific session preparation
    const debugDir = path.join(sessionPath, '.qwen-debug');
    try {
      fs.mkdirSync(debugDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(`[QwenAdapter] Failed to ensure Qwen debug directory ${debugDir}:`, error);
    }
  }

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    // Handle various Qwen-specific events
    if (event.type === 'message_start') {
      return { handled: true };
    }

    if (event.type === 'content_block_delta' && event.delta?.text) {
      appendAssistantOutput(event.delta.text);
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      return { handled: true };
    }

    if (event.type === 'error' && event.error) {
      const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
      appendAssistantOutput(`\n⚠️ Qwen reported an error: ${message}\n`);
      return { handled: true };
    }

    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    // For Qwen, we may need to handle image attachments differently
    // This is a placeholder implementation - actual Qwen CLI may have different image handling
    const cliArgs = [...sanitizedArgs.cliArgs];

    // Add a flag to indicate image attachment support
    if (!cliArgs.includes('--image')) {
      cliArgs.push('--image', imagePath);
    }

    return {
      ...sanitizedArgs,
      cliArgs,
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: sanitizedArgs.promptText,
      },
    };
  }

  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    // For Qwen with image attachments, build structured input if needed
    try {
      const imageData = fs.readFileSync(imageAttachment.path, { encoding: 'base64' });

      // Create structured input for Qwen with image
      const message = {
        type: 'user',
        content: [
          {
            type: 'text',
            text: imageAttachment.prompt || 'Analyze this image',
          },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: imageAttachment.mimeType,
              data: imageData,
            },
          },
        ],
      };

      return JSON.stringify(message) + '\n';
    } catch (error) {
      console.error('[QwenAdapter] Failed to read image for stdin:', error);
      return null;
    }
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stdoutBuffer = '';
    runtime.deliveredResponse = false;
    this.clearToolStatesForSession(context.sessionId);
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stdoutBuffer += payload.stripped;
    this.tryEmitResponse(context);
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stderrBuffer += payload.stripped;
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    if (event.type === 'system' && event.subtype === 'init') {
      verboseLog('✅ [Qwen] Session init:', event.session_id);
      return { handled: true };
    }

    if (event.type === 'assistant' && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === 'tool_use') {
          this.emitToolStartFromContent(content as Record<string, unknown>, context);
          continue;
        }

        if (content.type === 'tool_result') {
          this.emitToolResultFromContent(content as Record<string, unknown>, context);
          continue;
        }

        if (content.type === 'text' && content.text) {
          logAssistantMessage(content.text);
          appendAssistantOutput(content.text);

          safeWrite({
            type: 'message_added',
            message: {
              role: 'assistant',
              content: content.text,
              timestamp: new Date(),
            },
          });
        }
      }
      return { handled: true };
    }

    if (event.type === 'user' && event.message?.content) {
      let handled = false;
      for (const content of event.message.content) {
        if (content.type === 'tool_result') {
          this.emitToolResultFromContent(content as Record<string, unknown>, context);
          handled = true;
        }
      }
      if (handled) {
        return { handled: true };
      }
      return { handled: true };
    }

    if (event.type === 'result') {
      verboseLog('💰 [Qwen] Usage:', event.usage);
      return { handled: true };
    }

    return null;
  }

  private extractLastJsonObject(raw: string): string | null {
    if (!raw) {
      return null;
    }
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    let currentStart = -1;
    let lastCandidate: string | null = null;

    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (char === '\\') {
        if (inString) {
          escapeNext = true;
        }
        continue;
      }
      if (char === '"') {
        inString = !inString;
        continue;
      }
      if (inString) {
        continue;
      }
      if (char === '{') {
        if (depth === 0) {
          currentStart = i;
        }
        depth += 1;
      } else if (char === '}') {
        if (depth > 0) {
          depth -= 1;
          if (depth === 0 && currentStart !== -1) {
            lastCandidate = raw.slice(currentStart, i + 1);
            currentStart = -1;
          }
        }
      }
    }

    return lastCandidate;
  }

  private parseJsonPayload(raw: string): Record<string, unknown> | null {
    const candidate = this.extractLastJsonObject(raw);
    if (!candidate) {
      return null;
    }
    try {
      return JSON.parse(candidate);
    } catch (error) {
      console.warn('[QwenAdapter] Failed to parse JSON payload:', error);
      return null;
    }
  }

  private parseJsonResponse(raw: string): { response?: string } | null {
    return this.parseJsonPayload(raw) as { response?: string } | null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    this.clearToolStatesForSession(context.sessionId);
    const runtime = this.getRuntime(context);
    console.log(
      `[QwenAdapter] Process exit for session ${context.sessionId}. Stdout buffer length: ${runtime.stdoutBuffer.length}`
    );
    if (runtime.deliveredResponse) {
      return undefined;
    }

    const parsed = this.parseJsonResponse(runtime.stdoutBuffer);
    if (parsed?.response && typeof parsed.response === 'string') {
      const trimmed = parsed.response.trim();
      if (trimmed.length > 0) {
        return {
          assistantResponse: trimmed,
        };
      }
    }

    const fallback = runtime.stdoutBuffer.trim();
    if (fallback.length > 0) {
      console.warn(
        `[QwenAdapter] Falling back to raw stdout response (JSON parse failed, length ${runtime.stdoutBuffer.length})`
      );
      return {
        assistantResponse: fallback,
      };
    }

    const errorPayload = this.parseJsonPayload(runtime.stderrBuffer);
    if (errorPayload && typeof errorPayload === 'object') {
      const errorMessage = this.extractErrorMessage(errorPayload);
      if (errorMessage) {
        console.warn(`[QwenAdapter] Emitting stderr error message: ${errorMessage}`);
        return {
          assistantResponse: `⚠️ Qwen could not finish the request: ${errorMessage}`,
        };
      }
    }

    const stderrFallback = runtime.stderrBuffer.trim();
    if (stderrFallback.length > 0) {
      console.warn('[QwenAdapter] Using stderr fallback message for response');
      return {
        assistantResponse: `⚠️ Qwen exited without a response: ${stderrFallback}`,
      };
    }

    console.warn('[QwenAdapter] No response emitted; stdout/stderr buffers were empty');
    return undefined;
  }

  private tryEmitResponse(context: AdapterInvocationContext): boolean {
    const runtime = this.getRuntime(context);
    if (runtime.deliveredResponse) {
      return true;
    }
    const parsed = this.parseJsonResponse(runtime.stdoutBuffer);
    if (parsed?.response && typeof parsed.response === 'string') {
      const trimmed = parsed.response.trim();
      if (trimmed.length === 0) {
        return false;
      }
      runtime.deliveredResponse = true;
      this.emitAssistantResponse(trimmed, context);
      return true;
    }
    return false;
  }

  private emitAssistantResponse(text: string, context: AdapterInvocationContext): void {
    context.logAssistantMessage(text);
    context.appendAssistantOutput(text);
    context.safeWrite({
      type: 'message_added',
      message: {
        role: 'assistant',
        content: text,
        timestamp: new Date(),
      },
    });
  }

  private extractErrorMessage(payload: Record<string, unknown>): string | null {
    const error = payload?.error;
    if (!error || typeof error !== 'object') {
      return null;
    }

    const errorRecord = error as Record<string, unknown>;
    if (typeof errorRecord.message === 'string' && errorRecord.message.trim().length > 0) {
      return errorRecord.message.trim();
    }

    if (typeof errorRecord.type === 'string') {
      return errorRecord.type;
    }

    return null;
  }
}
