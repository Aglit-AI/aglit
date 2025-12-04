import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from '../../../utils/path-manager';

import type { ProviderIdentifier } from '../provider-process-manager-service';
import { stripAnsi } from '../support/ansi-service';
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
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

const shouldHideShellWarning = (): boolean => {
  const raw = process.env.AGLIT_HIDE_DIRECT_SHELL_MESSAGE;
  if (!raw) {
    return true;
  }
  const normalized = raw.toLowerCase();
  return normalized === '1' || normalized === 'true';
};

const EMIT_PROVIDER_TOOL_EVENTS = false;

export class CodexAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  readonly displayName = 'Codex';
  private _cliPath: string | null = null;

  /**
   * Lazy-load the CLI path to ensure provider modules are installed first
   */
  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getCodexCliPath();
    }
    return this._cliPath;
  }

  private getRuntime(context: AdapterInvocationContext): CodexInvocationRuntime {
    const key = 'codexRuntime';
    let runtime = context.runtimeState[key] as CodexInvocationRuntime | undefined;
    if (!runtime) {
      runtime = new CodexInvocationRuntime(context);
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn(
        '[CodexAdapter] Stripping session arguments from Codex provider args:',
        sessionArgMatches
      );
    }

    const bypassFlag = '--dangerously-bypass-approvals-and-sandbox';

    const sandboxShortFlag = '-s';
    const sandboxLongFlag = '--sandbox';
    const approvalShortFlag = '-a';
    const approvalLongFlag = '--ask-for-approval';

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      if (current === bypassFlag) {
        console.warn('[CodexAdapter] Removing dangerous bypass flag from provider args');
        continue;
      }

      // Strip any sandbox flags provided by the caller; we enforce our own policy below.
      if (
        current === sandboxShortFlag ||
        current === sandboxLongFlag ||
        current.startsWith(`${sandboxLongFlag}=`) ||
        (current.startsWith(`${sandboxShortFlag}`) && current.length > sandboxShortFlag.length)
      ) {
        if (
          (current === sandboxShortFlag || current === sandboxLongFlag) &&
          !current.includes('=')
        ) {
          // Skip the value token
          i += 1;
        }
        continue;
      }

      if (
        current === approvalShortFlag ||
        current === approvalLongFlag ||
        current.startsWith(`${approvalLongFlag}=`) ||
        (current.startsWith(approvalShortFlag) && current.length > approvalShortFlag.length)
      ) {
        if (
          (current === approvalShortFlag || current === approvalLongFlag) &&
          !current.includes('=')
        ) {
          i += 1;
        }
        continue;
      }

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

    sanitizedProviderArgs.push('-c', 'features.shell_tool=false');
    sanitizedProviderArgs.push('-c', 'features.unified_exec=false');
    sanitizedProviderArgs.push('-c', 'experimental_use_exec_command_tool=false');
    sanitizedProviderArgs.push('-c', 'experimental_use_unified_exec_tool=false');
    sanitizedProviderArgs.push('-c', 'tools.command=false');
    sanitizedProviderArgs.push('-c', 'tools.exec=false');
    sanitizedProviderArgs.push('-c', 'tools.bash=false');
    sanitizedProviderArgs.push('-c', 'tools.web_search=false');
    sanitizedProviderArgs.push('-c', 'exec_command.enabled=false');
    sanitizedProviderArgs.push('-c', 'shell.enabled=false');
    sanitizedProviderArgs.push('-c', 'shell_environment_policy.inherit="none"');

    const sandboxBehavior: 'bypass' | 'sandbox' = 'bypass';
    const isInteractive = typeof prompt === 'undefined';
    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : ['exec', '--skip-git-repo-check', '--experimental-json', ...sanitizedProviderArgs];

    if (!isInteractive && prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
      sandboxBehavior,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    console.log(`[CodexAdapter] getCommandSpec called`);
    console.log(`   Node executable: ${nodeExecutable}`);
    console.log(`   Codex CLI path: ${this.cliPath}`);
    // console.log(`   CLI args: ${sanitized.cliArgs.join(' ')}`);

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const escapeTomlString = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedProject = escapeTomlString(params.projectPath);
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const escapedNodeExecutable = escapeTomlString(nodeExecutable);
    const escapedCommandPath = escapeTomlString(params.commandPath);
    const summaryComment = params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY
      ? '# Terminal profile summary\n' +
        params.env.AGLIT_TERMINAL_PROFILE_SUMMARY.split('\n')
          .map(line => `# ${line}`)
          .join('\n') +
        '\n'
      : '';

    // Build environment section including model if specified
    const envEntries: [string, string | undefined][] = Object.entries(params.env || {});

    // Give Codex effectively infinite tool runtime by setting a huge timeout (≈100 years)
    // Codex CLI reads tool_timeout_sec from the MCP server entry in config.toml.
    // See codex docs: docs/config.md and mcp_cmd.rs: tool_timeout_sec is only read from config.
    const toolTimeoutSec = 100 * 365 * 24 * 60 * 60; // ~100 years in seconds

    const envSection = envEntries
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = ${JSON.stringify(String(value))}`)
      .join('\n');

    if (envSection) {
      return `${summaryComment}trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[features]
shell_tool = false
unified_exec = false

[mcp_servers."${serverName}"]
command = "${escapedNodeExecutable}"
args = ["${escapedCommandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]
tool_timeout_sec = ${toolTimeoutSec}

[mcp_servers."${serverName}".env]
${envSection}

[tools]
command = false
exec = false
bash = false
web_search = false

[exec_command]
enabled = false

[shell]
enabled = false

[shell_environment_policy]
inherit = "none"

[projects."${escapedProject}"]
trust_level = "trusted"
`;
    }

    return `${summaryComment}trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[features]
shell_tool = false
unified_exec = false

[mcp_servers."${serverName}"]
command = "${escapedNodeExecutable}"
args = ["${escapedCommandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[tools]
command = false
exec = false
bash = false
web_search = false

[exec_command]
enabled = false

[shell]
enabled = false

[shell_environment_policy]
inherit = "none"

[projects."${escapedProject}"]
trust_level = "trusted"
`;
  }

  writeConfigToHost(params: HostConfigParams): void {
    const codexHome = path.join(params.hostHomeDir, '.codex');
    const codexConfigDir = path.join(params.hostHomeDir, '.config', 'codex');

    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });

    ensureFileWithContent(path.join(codexHome, 'config.toml'), configContent);
    ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), configContent);
    console.log(`✅ [CodexAdapter] Updated host Codex config for session ${params.sessionId}`);
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
    // This is critical because the server may run on different ports in dev vs production.
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';

    const env: Record<string, string> = {
      CODEX_SESSION_PATH: context.sessionPath,
      CODEX_SESSION_ID: context.sessionId,
      // Enable MCP stdio server file logging to help diagnose process spawning issues
      AGLIT_ENABLE_MCP_FILE_LOG: '1',
      // Also suppress any stdout logging from shared utilities so Codex always
      // receives clean JSON on stdout.
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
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
    _sessionPath: string,
    workingDirectory: string
  ): void {
    console.log(
      `[CodexAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
  }

  handleStreamEvent(_event: any, _context: StreamEventContext): StreamEventResult | null {
    return null;
  }

  attachImage(imagePath: string, _mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    const cliArgs = [...sanitizedArgs.cliArgs];
    let promptArg: string | undefined;

    if (!sanitizedArgs.isInteractive && cliArgs.length > 0) {
      const candidate = cliArgs[cliArgs.length - 1];
      // Non-interactive runs append the prompt as the final argument – capture it so we can re-add
      if (typeof candidate === 'string' && !candidate.startsWith('-')) {
        promptArg = candidate;
        cliArgs.pop();
      }
    }

    const existingLongImageIndex = cliArgs.indexOf('--image');
    const existingShortImageIndex = cliArgs.indexOf('-i');
    if (existingLongImageIndex >= 0 && existingLongImageIndex + 1 < cliArgs.length) {
      cliArgs.splice(existingLongImageIndex, 2);
    } else if (existingShortImageIndex >= 0 && existingShortImageIndex + 1 < cliArgs.length) {
      cliArgs.splice(existingShortImageIndex, 2);
    }

    const execIndex = cliArgs.indexOf('exec');
    const insertionIndex = execIndex >= 0 ? execIndex + 1 : 0;
    cliArgs.splice(insertionIndex, 0, '--image', imagePath);

    if (promptArg) {
      cliArgs.push(promptArg);
    }

    return {
      ...sanitizedArgs,
      cliArgs,
    };
  }

  buildStdinContent(_imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    // Codex uses -i flag, no stdin content needed
    return null;
  }

  handleInvocationStart(payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleInvocationStart(payload);
  }

  shouldFilterPlainTextLine(line: string, context: AdapterInvocationContext): boolean {
    return this.getRuntime(context).shouldFilterPlainTextLine(line);
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleStdoutChunk(payload);
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    return this.getRuntime(context).handleInvocationEvent(event);
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    return this.getRuntime(context).handleProcessExit();
  }
}

class CodexInvocationRuntime {
  private readonly toolExecutions: any[] = [];
  private readonly blockedCommandIds = new Set<string>();
  private readonly codexMcpToolIndex = new Map<string, CodexMcpToolStartInfo[]>();
  private codexLineBuffer = '';
  private codexPendingTool: CodexToolExecutionState | null = null;
  private readonly diagnosticFilter = createCodexDiagnosticFilter();
  private hasEmittedAssistantMessage = false;
  private appendedOutputLength = 0;
  private reasoningSegments: Array<{ start: number; end: number }> = [];

  constructor(private readonly context: AdapterInvocationContext) {}

  handleInvocationStart(payload: InvocationStartPayload): void {
    const { verboseLog, runtimeState, sessionPath } = this.context;
    const combinedPrompt = payload.prompt ?? '';

    this.hasEmittedAssistantMessage = false;
    this.appendedOutputLength = 0;
    this.reasoningSegments = [];

    verboseLog(
      `📝 [CodexAdapter] Final prompt (${combinedPrompt.length} chars) prepared for Codex`
    );

    const codexLogPath = path.join(sessionPath, 'codex-cli.log');
    try {
      const stream = fs.createWriteStream(codexLogPath, { flags: 'a' });
      runtimeState.providerLogStream = stream;
      stream.write(`\n=== Codex invocation started ${new Date().toISOString()} ===\n`);
      if (combinedPrompt) {
        stream.write(`[PROMPT PREVIEW] ${combinedPrompt.slice(0, 4000)}\n`);
      }
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to open Codex log file:', error);
      runtimeState.providerLogStream = null;
    }
  }

  shouldFilterPlainTextLine(line: string): boolean {
    return this.diagnosticFilter.shouldSkip(line);
  }

  handleStdoutChunk(payload: StdoutChunkPayload): void {
    const chunk = payload.stripped;
    if (!chunk) {
      return;
    }

    this.codexLineBuffer += chunk;
    let newlineIndex = this.codexLineBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.codexLineBuffer.slice(0, newlineIndex);
      this.codexLineBuffer = this.codexLineBuffer.slice(newlineIndex + 1);
      this.processCodexOutputLine(line);
      newlineIndex = this.codexLineBuffer.indexOf('\n');
    }
  }

  private processCodexOutputLine(rawLine: string): void {
    const trimmedLine = rawLine.trim();
    const sanitizedLine = stripAnsi(trimmedLine);
    if (!trimmedLine) {
      return;
    }

    const toolStartMatch = sanitizedLine.match(/^\[(.+?)\]\s+tool\s+([A-Za-z0-9_.-]+)\((.*)\)$/);
    if (toolStartMatch) {
      if (
        this.codexPendingTool &&
        this.codexPendingTool.collectingResult &&
        this.codexPendingTool.resultLines.length > 0
      ) {
        const pendingResult = this.safeParseJson(this.codexPendingTool.resultLines.join('\n'));
        this.finalizeCodexTool(
          this.codexPendingTool,
          pendingResult ?? this.codexPendingTool.resultLines.join('\n')
        );
      }

      let parsedArguments: Record<string, any> = {};
      if (toolStartMatch[3]) {
        try {
          parsedArguments = JSON.parse(toolStartMatch[3]);
        } catch (parseError) {
          console.warn('⚠️ [CodexAdapter] Failed to parse Codex tool arguments:', parseError);
        }
      }

      const startedAtIso = this.parseCodexTimestamp(toolStartMatch[1]);

      this.codexPendingTool = {
        id: crypto.randomUUID(),
        toolName: toolStartMatch[2],
        arguments: parsedArguments,
        startedAtIso,
        completedAtIso: undefined,
        waitingForResult: false,
        collectingResult: false,
        resultLines: [],
        isError: false,
      };
      this.emitCodexToolStart(this.codexPendingTool);
      return;
    }

    if (this.codexPendingTool && !this.codexPendingTool.collectingResult) {
      const toolResultHeaderMatch = sanitizedLine.match(
        /^\[(.+?)\]\s+([A-Za-z0-9_.-]+)\((.*)\)\s+(success|error)[^:]*:/i
      );
      if (toolResultHeaderMatch && toolResultHeaderMatch[2] === this.codexPendingTool.toolName) {
        this.codexPendingTool.completedAtIso = this.parseCodexTimestamp(toolResultHeaderMatch[1]);
        this.codexPendingTool.isError = toolResultHeaderMatch[4].toLowerCase() !== 'success';
        this.codexPendingTool.waitingForResult = true;
        this.codexPendingTool.resultLines = [];
        return;
      }
    }

    if (this.codexPendingTool && this.codexPendingTool.waitingForResult) {
      this.codexPendingTool.waitingForResult = false;
      this.codexPendingTool.collectingResult = true;
      this.codexPendingTool.resultLines = sanitizedLine ? [sanitizedLine] : [];

      if (sanitizedLine.startsWith('{') || sanitizedLine.startsWith('[')) {
        const immediateParse = this.safeParseJson(sanitizedLine);
        if (immediateParse !== null) {
          this.finalizeCodexTool(this.codexPendingTool, immediateParse);
          this.codexPendingTool = null;
        }
      } else if (!trimmedLine) {
        this.finalizeCodexTool(this.codexPendingTool, {
          content: [{ type: 'text', text: '' }],
          isError: this.codexPendingTool.isError,
        });
        this.codexPendingTool = null;
      }
      return;
    }

    if (this.codexPendingTool && this.codexPendingTool.collectingResult) {
      if (sanitizedLine === '') {
        const textResult = this.codexPendingTool.resultLines.join('\n').trim();
        this.finalizeCodexTool(
          this.codexPendingTool,
          textResult || {
            content: [{ type: 'text', text: '' }],
            isError: this.codexPendingTool.isError,
          }
        );
        this.codexPendingTool = null;
        return;
      }
      this.codexPendingTool.resultLines.push(sanitizedLine);
      const joined = this.codexPendingTool.resultLines.join('\n');
      const parsed = this.safeParseJson(joined);
      if (parsed !== null) {
        this.finalizeCodexTool(this.codexPendingTool, parsed);
        this.codexPendingTool = null;
      }
    }
  }

  private safeParseJson(value: string): any | null {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private parseCodexTimestamp(value: string | undefined): string {
    if (!value) {
      return new Date().toISOString();
    }

    const normalized = value.endsWith('Z') ? value : `${value}Z`;
    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) {
      return new Date().toISOString();
    }
    return parsed.toISOString();
  }

  private emitCodexToolStart(toolState: CodexToolExecutionState): void {
    if (!EMIT_PROVIDER_TOOL_EVENTS) {
      return;
    }
    const timestampIso = toolState.startedAtIso || new Date().toISOString();
    const startEvent = {
      type: 'tool_start',
      data: {
        id: toolState.id,
        toolName: toolState.toolName,
        arguments: toolState.arguments,
        timestamp: new Date(timestampIso),
        toolExecutionContext: {
          callId: toolState.id,
          status: 'executing' as const,
        },
      },
    };

    this.context.safeWrite({
      ...startEvent,
      data: {
        ...startEvent.data,
        timestamp: timestampIso,
        toolExecutionContext: {
          ...startEvent.data.toolExecutionContext,
          status: 'executing' as const,
        },
      },
    });
  }

  private normalizeCodexResponse(rawResult: any, isError: boolean): any {
    if (rawResult && typeof rawResult === 'object') {
      const response = rawResult;
      response.isError = Boolean(isError || response.isError);
      response._meta = {
        ...(response._meta || {}),
        source: 'codex',
      };
      return response;
    }

    const fallbackText =
      typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2);

    return {
      content: [{ type: 'text', text: fallbackText }],
      isError: Boolean(isError),
      _meta: {
        source: 'codex',
      },
    };
  }

  private finalizeCodexTool(toolState: CodexToolExecutionState, rawResult: any): void {
    if (!EMIT_PROVIDER_TOOL_EVENTS) {
      return;
    }
    const { safeWrite } = this.context;
    const normalizedResult = this.normalizeCodexResponse(rawResult, toolState.isError ?? false);
    const completedAtIso = toolState.completedAtIso || new Date().toISOString();
    const filePath = toolState.filePath;
    const fileName = toolState.fileName;

    const isError = Boolean(toolState.isError);
    const completeEvent = {
      type: 'tool_result',
      data: {
        isError,
        id: toolState.id,
        toolName: toolState.toolName,
        arguments: toolState.arguments,
        result: normalizedResult,
        timestamp: completedAtIso,
        toolExecutionContext: {
          callId: toolState.id,
          status: (isError ? 'error' : 'completed') as 'error' | 'completed',
        },
        // Keep fileName/filePath at result level for codex-specific file tracking
        ...(fileName ? { fileName } : {}),
        ...(filePath ? { filePath } : {}),
      },
    };

    safeWrite({
      ...completeEvent,
      data: {
        ...completeEvent.data,
        timestamp: completedAtIso,
      },
    });

    if (completeEvent.data.isError) {
      const errorText =
        extractToolErrorText(rawResult) ??
        extractToolErrorText(completeEvent.data.result) ??
        extractToolErrorText(toolState.resultLines?.join('\n') ?? undefined);

      safeWrite({
        type: 'tool_error',
        data: {
          ...completeEvent.data,
          error: errorText,
          toolExecutionContext: {
            callId: toolState.id,
            status: 'error' as const,
          },
        },
      });
    }
  }

  handleInvocationEvent(event: any): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { verboseLog, logAssistantMessage, safeWrite, sessionId } = this.context;

    if (event.type === 'session.created') {
      verboseLog('✅ [Codex] Session created:', event.session_id);
      return { handled: true };
    }

    // Handle turn.failed - this includes usage limit errors
    if (event.type === 'turn.failed' && event.error) {
      const errorMessage =
        typeof event.error === 'string'
          ? event.error
          : typeof event.error.message === 'string'
            ? event.error.message
            : JSON.stringify(event.error);

      verboseLog('❌ [Codex] Turn failed:', errorMessage);

      // Check if this is a usage limit error
      const isUsageLimitError =
        errorMessage.includes('usage limit') ||
        errorMessage.includes('purchase more credits') ||
        errorMessage.includes('try again at');

      // Create a user-friendly message
      let userMessage: string;
      if (isUsageLimitError) {
        userMessage = `⚠️ **Codex Usage Limit Reached**\n\n${errorMessage}\n\nYou can purchase more credits or wait until your limit resets to continue using Codex.`;
      } else {
        userMessage = `⚠️ **Codex Error**\n\n${errorMessage}`;
      }

      // Emit this as an assistant message so the user sees it in the chat
      this.hasEmittedAssistantMessage = true;
      logAssistantMessage(userMessage);
      this.appendStreamingOutput(userMessage + '\n');
      safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: userMessage,
          timestamp: new Date(),
        },
      });

      return { handled: true };
    }

    // Handle error events (these may come before turn.failed for transient errors like reconnecting)
    if (event.type === 'error' && event.message) {
      const errorMessage =
        typeof event.message === 'string' ? event.message : JSON.stringify(event.message);

      // Skip "Reconnecting..." messages as they're transient
      if (errorMessage.includes('Reconnecting...')) {
        verboseLog('🔄 [Codex] Reconnecting:', errorMessage);
        return { handled: true };
      }

      verboseLog('⚠️ [Codex] Error event:', errorMessage);
      // Don't emit error events as messages - they'll be followed by turn.failed
      // which we handle above with a proper user message
      return { handled: true };
    }

    if (event.type === 'item.completed' && event.item) {
      const item = event.item;
      const rawItemType =
        (typeof item.item_type === 'string' ? item.item_type : undefined) ??
        (typeof item.type === 'string' ? item.type : undefined) ??
        '';
      const normalizedItemType = rawItemType.toLowerCase();
      verboseLog(
        `🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`
      );

      const isReasoning =
        normalizedItemType === 'reasoning' ||
        (typeof item.is_thinking === 'boolean' && item.is_thinking === true);
      const isCommandExecution =
        normalizedItemType === 'command_execution' ||
        normalizedItemType === 'command_result' ||
        normalizedItemType === 'command' ||
        typeof item.command === 'string';
      const isMcpToolExecution =
        normalizedItemType === 'mcp_tool_execution' ||
        normalizedItemType === 'mcp_tool' ||
        typeof item.tool_name === 'string';
      const isAssistantMessage =
        normalizedItemType === 'assistant_message' ||
        normalizedItemType === 'message' ||
        (!isReasoning &&
          !isCommandExecution &&
          !isMcpToolExecution &&
          typeof item.text === 'string');

      const isFileChange =
        normalizedItemType === 'file_change' ||
        (Array.isArray(item.changes) && item.changes.length > 0);

      if (isCommandExecution) {
        const commandKey =
          (typeof item.id === 'string' && item.id) ||
          (typeof item.command === 'string' && item.command
            ? `command:${item.command}`
            : undefined) ||
          crypto.randomUUID();

        if (!this.blockedCommandIds.has(commandKey)) {
          this.blockedCommandIds.add(commandKey);
          this.handleBlockedCommandExecution({
            toolId: commandKey,
            commandText: typeof item.command === 'string' ? item.command : undefined,
          });
        }

        return { handled: true };
      }

      if (isReasoning && item.text) {
        verboseLog('💭 [Codex] Reasoning:', item.text);
        logAssistantMessage(item.text, {
          metadata: { isReasoning: true },
        });
        const reasoningChunk = `${item.text}\n\n`;
        this.appendStreamingOutput(reasoningChunk, { reasoning: true });

        safeWrite({
          type: 'message_added',
          message: {
            role: 'assistant',
            content: item.text,
            timestamp: new Date(),
          },
        });
        return { handled: true };
      }

      if (isMcpToolExecution && EMIT_PROVIDER_TOOL_EVENTS) {
        const toolId = (typeof item.id === 'string' && item.id) || crypto.randomUUID();
        const toolArguments = item.arguments || {};
        const argumentsHash = computeArgumentsHash(toolArguments);

        if (argumentsHash) {
          const existingList = this.codexMcpToolIndex.get(argumentsHash);
          if (existingList) {
            const matchIndex = existingList.findIndex(entry => entry.toolId === toolId);
            if (matchIndex !== -1) {
              existingList.splice(matchIndex, 1);
            }
            if (existingList.length === 0) {
              this.codexMcpToolIndex.delete(argumentsHash);
            } else {
              this.codexMcpToolIndex.set(argumentsHash, existingList);
            }
          }
        }
      }

      if (isFileChange && EMIT_PROVIDER_TOOL_EVENTS) {
        this.handleFileChangeItem(item);
      }

      if (isMcpToolExecution || isFileChange) {
        if (!EMIT_PROVIDER_TOOL_EVENTS) {
          return { handled: true };
        }
        const toolId = (typeof item.id === 'string' && item.id) || crypto.randomUUID();
        const toolName = isFileChange ? 'File Change' : item.tool_name || 'Unknown';
        const toolArguments = isFileChange
          ? {
              changes: Array.isArray(item.changes)
                ? item.changes.map((raw: unknown) => {
                    const change = raw as Record<string, unknown>;
                    return {
                      path:
                        (typeof change.path === 'string' && change.path) ||
                        (typeof change.file === 'string' && change.file) ||
                        (typeof change.target === 'string' && change.target) ||
                        undefined,
                      kind:
                        (typeof change.kind === 'string' && change.kind) ||
                        (typeof change.status === 'string' && change.status) ||
                        undefined,
                    };
                  })
                : [],
            }
          : item.arguments || {};
        const timestampIso =
          (typeof item.created_at === 'string' && item.created_at) || new Date().toISOString();

        const toolSource = isFileChange
          ? 'codex_file_change'
          : isMcpToolExecution
            ? 'codex_mcp'
            : 'codex_command';

        const toolExecutionContext = {
          callId: toolId,
          status: 'executing' as const,
          source: toolSource,
        };

        let argumentsHash: string | undefined;
        if (isMcpToolExecution) {
          argumentsHash = computeArgumentsHash(toolArguments);
          if (argumentsHash) {
            const newEntry: CodexMcpToolStartInfo = {
              toolId,
              toolName,
              argumentsHash,
              startedAt: Date.now(),
            };
            const existingList = this.codexMcpToolIndex.get(argumentsHash);
            if (existingList) {
              existingList.push(newEntry);
            } else {
              this.codexMcpToolIndex.set(argumentsHash, [newEntry]);
            }
          }
        }

        const existingIndex = this.toolExecutions.findIndex(
          tool => typeof tool?.id === 'string' && tool.id === toolId
        );

        if (existingIndex === -1) {
          this.toolExecutions.push({
            id: toolId,
            toolName,
            arguments: toolArguments,
            result: null,
            isError: false,
            timestamp: new Date(timestampIso),
            toolExecutionContext,
          });
        } else {
          this.toolExecutions[existingIndex] = {
            ...this.toolExecutions[existingIndex],
            toolName,
            arguments: toolArguments,
            result: null,
            isError: false,
            timestamp: new Date(timestampIso),
            toolExecutionContext: {
              ...(this.toolExecutions[existingIndex].toolExecutionContext || {}),
              ...toolExecutionContext,
            },
          };
        }

        safeWrite({
          type: 'tool_start',
          data: {
            id: toolId,
            toolName,
            arguments: toolArguments,
            timestamp: timestampIso,
            toolExecutionContext,
          },
        });
        return { handled: true };
      }

      if (isAssistantMessage && typeof item.text === 'string') {
        this.hasEmittedAssistantMessage = true;
        logAssistantMessage(item.text);
        this.appendStreamingOutput(item.text + '\n');
        safeWrite({
          type: 'message_added',
          message: {
            role: 'assistant',
            content: item.text,
            timestamp: new Date(),
          },
        });
        return { handled: true };
      }

      return { handled: true };
    }

    return null;
  }

  private handleFileChangeItem(item: any): void {
    if (!EMIT_PROVIDER_TOOL_EVENTS) {
      return;
    }
    const { safeWrite, sessionId } = this.context;
    const toolId = (typeof item.id === 'string' && item.id) || crypto.randomUUID();
    const timestamp = new Date();
    const changes: Array<{
      path?: string;
      kind?: string;
      status?: string;
    }> = Array.isArray(item.changes) ? item.changes : [];

    const summaryLines = changes.map(change => {
      const changeRecord = change as Record<string, unknown>;
      const kind =
        (typeof changeRecord.kind === 'string' && changeRecord.kind) ||
        (typeof changeRecord.status === 'string' && changeRecord.status) ||
        'update';
      const pathValue =
        (typeof changeRecord.path === 'string' && changeRecord.path) ||
        (typeof changeRecord.file === 'string' && changeRecord.file) ||
        (typeof changeRecord.target === 'string' && changeRecord.target) ||
        'unknown file';
      const statusValue = change.status && change.status !== kind ? ` (${change.status})` : '';
      return `${kind}${statusValue}: ${pathValue}`;
    });
    const resultText =
      summaryLines.length > 0
        ? summaryLines.join('\n')
        : typeof item.text === 'string'
          ? item.text
          : 'Files modified.';

    const toolExecutionContext = {
      callId: toolId,
      status: 'completed' as const,
      source: 'codex_file_change',
    };

    const argumentsPayload = {
      changes: changes.map(raw => {
        const change = raw as Record<string, unknown>;
        return {
          path:
            (typeof change.path === 'string' && change.path) ||
            (typeof change.file === 'string' && change.file) ||
            (typeof change.target === 'string' && change.target) ||
            undefined,
          kind: typeof change.kind === 'string' ? change.kind : undefined,
          status: typeof change.status === 'string' ? change.status : undefined,
        };
      }),
    };

    const existingIndex = this.toolExecutions.findIndex(
      tool => typeof tool?.id === 'string' && tool.id === toolId
    );

    if (existingIndex === -1) {
      this.toolExecutions.push({
        id: toolId,
        toolName: 'File Change',
        arguments: argumentsPayload,
        result: resultText,
        isError: false,
        timestamp,
        toolExecutionContext,
        sessionId,
      });
    } else {
      this.toolExecutions[existingIndex] = {
        ...this.toolExecutions[existingIndex],
        toolName: 'File Change',
        arguments: argumentsPayload,
        result: resultText,
        isError: false,
        timestamp,
        sessionId,
        toolExecutionContext: {
          ...(this.toolExecutions[existingIndex].toolExecutionContext || {}),
          ...toolExecutionContext,
        },
      };
    }

    safeWrite({
      type: 'tool_complete',
      data: {
        id: toolId,
        toolName: 'File Change',
        arguments: argumentsPayload,
        result: resultText,
        isError: false,
        timestamp,
        toolExecutionContext,
      },
    });
  }

  handleProcessExit(): ProcessExitResult | void {
    if (this.codexLineBuffer.trim()) {
      this.processCodexOutputLine(this.codexLineBuffer);
      this.codexLineBuffer = '';
    }

    if (this.codexPendingTool && this.codexPendingTool.resultLines.length > 0) {
      const parsed = this.safeParseJson(this.codexPendingTool.resultLines.join('\n'));
      this.finalizeCodexTool(
        this.codexPendingTool,
        parsed ?? this.codexPendingTool.resultLines.join('\n')
      );
      this.codexPendingTool = null;
    }

    if (this.hasEmittedAssistantMessage) {
      return undefined;
    }

    const assistantOutput = this.context.getAssistantOutput();
    if (!assistantOutput || !assistantOutput.trim()) {
      return undefined;
    }

    const adjustedOutput = this.stripReasoningFromOutput(assistantOutput);
    if (!adjustedOutput.trim()) {
      this.context.verboseLog(
        'ℹ️ [CodexAdapter] Skipping fallback assistant response because only reasoning text was emitted.'
      );
      return undefined;
    }

    const finalMessage = extractFinalCodexMessage(adjustedOutput);
    if (finalMessage) {
      const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
      if (finalForEvent.trim()) {
        this.context.safeWrite({ type: 'output', data: `${finalForEvent}\n` });
      }
      return { assistantResponse: finalMessage };
    }

    return undefined;
  }

  private appendStreamingOutput(chunk: string, options?: { reasoning?: boolean }): void {
    if (!chunk) {
      return;
    }

    this.context.appendAssistantOutput(chunk);

    const start = this.appendedOutputLength;
    this.appendedOutputLength += chunk.length;

    if (options?.reasoning && chunk.length > 0) {
      this.reasoningSegments.push({ start, end: this.appendedOutputLength });
    }
  }

  private stripReasoningFromOutput(output: string): string {
    if (
      this.reasoningSegments.length === 0 ||
      this.appendedOutputLength === 0 ||
      output.length < this.appendedOutputLength
    ) {
      return output;
    }

    let cursor = 0;
    let result = '';

    for (const segment of this.reasoningSegments) {
      const start = Math.max(0, Math.min(segment.start, output.length));
      const end = Math.max(start, Math.min(segment.end, output.length));

      if (start > cursor) {
        result += output.slice(cursor, start);
      }

      cursor = Math.max(cursor, end);
    }

    if (cursor < output.length) {
      result += output.slice(cursor);
    }

    return result;
  }

  private handleBlockedCommandExecution(params: { toolId?: string; commandText?: string }): void {
    const attemptedCommand = params.commandText ? params.commandText.trim() : undefined;
    if (shouldHideShellWarning()) {
      this.context.verboseLog(
        '🚫 [Codex] Blocked direct command execution attempt (suppressed warning).',
        attemptedCommand ? `Command: ${attemptedCommand}` : ''
      );
      return;
    }

    const guidanceLines = [
      'Direct shell access is disabled in this Aglit session.',
      'Use the MCP terminal tools to run commands instead:',
      '1. Open a terminal with `p1_terminal_open_terminal`.',
      '2. Send commands via `p1_terminal_type` (include \\n for Enter).',
      '   Use `p1_terminal_file_write` or `p1_terminal_file_update` to edit files directly.',
      '3. Read output with `p1_terminal_view_terminal`.',
      '4. Close terminals with `p1_terminal_close_terminal` when finished.',
    ];
    if (attemptedCommand) {
      guidanceLines.push('', `Attempted command: \`${attemptedCommand}\``);
    }
    const guidance = guidanceLines.join('\n');

    this.context.verboseLog(
      '🚫 [Codex] Blocked direct command execution attempt.',
      attemptedCommand ? `Command: ${attemptedCommand}` : ''
    );

    this.context.logAssistantMessage(guidance, {
      metadata: {
        blockedCommandExecution: true,
        hidden: true,
        ...(attemptedCommand ? { attemptedCommand } : {}),
      },
    });
  }
}

function extractToolErrorText(input: unknown): string | undefined {
  const normalize = (value?: string): string | undefined => {
    if (!value) {
      return undefined;
    }
    const trimmed = stripAnsi(value).trim();
    if (!trimmed) {
      return undefined;
    }
    return trimmed.length > 400 ? `${trimmed.slice(0, 400).trimEnd()}…` : trimmed;
  };

  if (!input) {
    return undefined;
  }

  if (typeof input === 'string') {
    return normalize(input);
  }

  if (typeof input !== 'object') {
    return undefined;
  }

  const record = input as Record<string, unknown>;

  if (typeof record.error === 'string') {
    return normalize(record.error);
  }
  if (typeof record.message === 'string') {
    return normalize(record.message);
  }
  if (typeof record.response === 'string') {
    return normalize(record.response);
  }

  if (record.response && typeof record.response === 'object') {
    const nested = extractToolErrorText(record.response);
    if (nested) {
      return nested;
    }
  }

  if (typeof record.details === 'string') {
    return normalize(record.details);
  }

  return normalize(JSON.stringify(record));
}

export interface CodexToolExecutionState {
  id: string;
  toolName: string;
  arguments: Record<string, any>;
  startedAtIso?: string;
  completedAtIso?: string;
  waitingForResult?: boolean;
  collectingResult?: boolean;
  resultLines: string[];
  isError?: boolean;
  fileName?: string;
  filePath?: string;
}

export interface CodexMcpToolStartInfo {
  toolId: string;
  toolName: string;
  argumentsHash: string;
  startedAt: number;
}

const CODEX_DIAGNOSTIC_LINE_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+codex_[a-zA-Z0-9_:]+:/;

const CODEX_DIAGNOSTIC_CONTINUATION_REGEX =
  /^(?:Caused by:|Stack backtrace:|\d+:|\d+\s+-|\s*at\s+)/i;

export const createCodexDiagnosticFilter = () => {
  const disableFilter = (
    process.env.CODEX_LOG_LEVEL ??
    process.env.AGLIT_FORCE_CODEX_DIAGNOSTICS ??
    ''
  )
    .toLowerCase()
    .includes('debug');
  let suppressingDiagnostics = false;

  return {
    shouldSkip(line: string): boolean {
      if (disableFilter) {
        return false;
      }
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        suppressingDiagnostics = false;
        return false;
      }

      if (CODEX_DIAGNOSTIC_LINE_REGEX.test(trimmed)) {
        suppressingDiagnostics = true;
        return true;
      }

      if (!suppressingDiagnostics) {
        return false;
      }

      if (
        CODEX_DIAGNOSTIC_CONTINUATION_REGEX.test(trimmed) ||
        trimmed.toLowerCase().startsWith('caused by:')
      ) {
        return true;
      }

      suppressingDiagnostics = false;
      return false;
    },
  };
};

export const extractFinalCodexMessage = (rawOutput: string): string => {
  if (!rawOutput) {
    return '';
  }

  const normalized = rawOutput.replace(/\r/g, '');
  const lines = normalized.split('\n');
  let lastPromptIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const sanitized = stripAnsi(lines[index]).trim();
    if (sanitized.endsWith('codex')) {
      lastPromptIndex = index;
    }
  }

  if (lastPromptIndex === -1) {
    return stripAnsi(normalized).trim();
  }

  const collected: string[] = [];
  let collecting = false;

  for (let cursor = lastPromptIndex + 1; cursor < lines.length; cursor += 1) {
    const originalLine = lines[cursor];
    const sanitized = stripAnsi(originalLine);
    const trimmed = sanitized.trim();

    if (!collecting) {
      if (!trimmed) {
        continue;
      }

      if (/^\[/.test(trimmed)) {
        break;
      }

      if (/^-+$/.test(trimmed)) {
        continue;
      }

      collected.push(sanitized.trimEnd());
      collecting = true;
      continue;
    }

    if (/^\[/.test(trimmed)) {
      break;
    }

    collected.push(sanitized.trimEnd());
  }

  if (collected.length === 0) {
    return stripAnsi(normalized).trim();
  }

  const result = collected.join('\n');
  return result.replace(/[\s\u00A0]+$/, '');
};

export const stableSerialize = (value: unknown): string => {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => [key, val] as const)
      .sort(([a], [b]) => a.localeCompare(b));

    const serializedEntries = entries.map(
      ([key, val]) => `${JSON.stringify(key)}:${stableSerialize(val)}`
    );
    return `{${serializedEntries.join(',')}}`;
  }

  return JSON.stringify(String(value));
};

export const computeArgumentsHash = (value: unknown): string => {
  try {
    const serialized = stableSerialize(value ?? {});
    return crypto.createHash('sha1').update(serialized).digest('hex');
  } catch {
    return '';
  }
};
