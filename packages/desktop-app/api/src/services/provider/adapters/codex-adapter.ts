import * as crypto from 'crypto';
import { PathManager } from '../../../utils/path-manager';
import * as fs from 'fs';
import * as path from 'path';

import type { ProviderIdentifier } from '../provider-invocation-service';
import {
  isAppToolEvent,
  isBrowserToolEvent,
  isDesktopToolEvent,
  resolveToolIdentifier,
} from '../utils/tool-event-service';
import { stripAnsi } from '../utils/ansi-service';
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
  ToolFileEventPayload,
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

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

    sanitizedProviderArgs.push('-c', 'experimental_use_exec_command_tool=false');
    sanitizedProviderArgs.push('-c', 'experimental_use_unified_exec_tool=false');
    sanitizedProviderArgs.push('-c', 'tools.command.enabled=false');
    sanitizedProviderArgs.push('-c', 'tools.exec.enabled=false');
    sanitizedProviderArgs.push('-c', 'tools.bash.enabled=false');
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
    console.log(`   CLI args: ${sanitized.cliArgs.join(' ')}`);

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
    if (params.env?.AGLIT_MODEL) {
      envEntries.push(['AGLIT_MODEL', params.env.AGLIT_MODEL]);
    }

    const envSection = envEntries
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = ${JSON.stringify(String(value))}`)
      .join('\n');

    if (envSection) {
      return `${summaryComment}trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[mcp_servers."${serverName}"]
command = "${escapedNodeExecutable}"
args = ["${escapedCommandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[tools.command]
enabled = false

[tools.exec]
enabled = false

[tools.bash]
enabled = false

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

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[tools.command]
enabled = false

[tools.exec]
enabled = false

[tools.bash]
enabled = false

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
    const env: Record<string, string> = {
      CODEX_SESSION_PATH: context.sessionPath,
      CODEX_SESSION_ID: context.sessionId,
      // Enable verbose CLI logging so silent exits have diagnostic detail
      CODEX_LOG_LEVEL: 'debug',
      // Enable MCP stdio server file logging to help diagnose process spawning issues
      AGLIT_ENABLE_MCP_FILE_LOG: '1',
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
    // For Codex, add the -i flag with the image path
    return {
      ...sanitizedArgs,
      cliArgs: ['-i', imagePath, ...sanitizedArgs.cliArgs],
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

  handleToolFileUpdate(payload: ToolFileEventPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleToolFileUpdate(payload);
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
  private readonly processedToolFiles = new Map<string, number>();
  private readonly diagnosticFilter = createCodexDiagnosticFilter();

  constructor(private readonly context: AdapterInvocationContext) {}

  handleInvocationStart(payload: InvocationStartPayload): void {
    const { verboseLog, runtimeState, sessionPath } = this.context;
    const combinedPrompt = payload.prompt ?? '';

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

  handleToolFileUpdate(payload: ToolFileEventPayload): void {
    const { toolUseDir, safeWrite, verboseLog, sessionId, conversationLogPath, runtimeState } =
      this.context;
    const toolFilePath = path.join(toolUseDir, payload.filename);

    let stat: fs.Stats;
    try {
      stat = fs.statSync(toolFilePath);
    } catch {
      return;
    }

    const previous = this.processedToolFiles.get(payload.filename);
    if (previous !== undefined && stat.mtimeMs <= previous) {
      verboseLog(`⏭️ [CodexAdapter] Skipping unchanged tool file: ${payload.filename}`);
      return;
    }

    let toolFileContent: string;
    try {
      toolFileContent = fs.readFileSync(toolFilePath, 'utf-8');
    } catch (readError) {
      console.warn(`⚠️ [CodexAdapter] Failed to read tool file ${payload.filename}:`, readError);
      return;
    }

    let toolData: any;
    try {
      toolData = JSON.parse(toolFileContent);
    } catch {
      verboseLog(`⚠️ [CodexAdapter] Tool file not yet valid JSON, skipping: ${payload.filename}`);
      return;
    }

    this.processedToolFiles.set(payload.filename, stat.mtimeMs);

    const timestampMatch = payload.filename.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)/);
    const timestamp = timestampMatch
      ? timestampMatch[1].replace(/-(\d{2})-(\d{2})Z$/, ':$1:$2Z')
      : new Date().toISOString();

    const toolName = toolData.request?.toolName || toolData.toolName || 'unknown';
    const toolArguments = toolData.request?.arguments || toolData.arguments || {};
    const argumentsHash = computeArgumentsHash(toolArguments);
    const resolvedIdentifier = resolveToolIdentifier(toolName, toolData.metadata);

    let resolvedToolId = payload.filename.replace('.json', '');
    let matchedIndex = -1;

    if (argumentsHash) {
      const existingEntries = this.codexMcpToolIndex.get(argumentsHash);
      if (existingEntries && existingEntries.length > 0) {
        const candidateIndex = existingEntries.findIndex(entry => {
          const candidateIdentifier = resolveToolIdentifier(entry.toolName, null);
          return candidateIdentifier === resolvedIdentifier || entry.toolId === resolvedToolId;
        });
        const candidate =
          candidateIndex >= 0
            ? existingEntries.splice(candidateIndex, 1)[0]
            : existingEntries.shift();

        if (candidate) {
          resolvedToolId = candidate.toolId;
        }

        if (!existingEntries || existingEntries.length === 0) {
          this.codexMcpToolIndex.delete(argumentsHash);
        } else {
          this.codexMcpToolIndex.set(argumentsHash, existingEntries);
        }
      }
    }

    if (matchedIndex === -1) {
      matchedIndex = this.toolExecutions.findIndex(tool => {
        if (!tool || typeof tool?.id !== 'string') {
          return false;
        }
        const toolIdentifier = resolveToolIdentifier(tool.toolName, tool.metadata);
        return (
          tool.id === resolvedToolId ||
          (argumentsHash &&
            typeof tool?.metadata?.argumentsHash === 'string' &&
            tool.metadata.argumentsHash === argumentsHash &&
            toolIdentifier === resolvedIdentifier)
        );
      });

      if (matchedIndex !== -1) {
        resolvedToolId = this.toolExecutions[matchedIndex].id;
      }
    }

    if (matchedIndex === -1 && argumentsHash) {
      matchedIndex = this.toolExecutions.findIndex(tool => {
        if (!tool || typeof tool?.metadata?.argumentsHash !== 'string') {
          return false;
        }
        return (
          tool.metadata.argumentsHash === argumentsHash &&
          resolveToolIdentifier(tool.toolName, tool.metadata) === resolvedIdentifier
        );
      });
      if (matchedIndex !== -1) {
        resolvedToolId = this.toolExecutions[matchedIndex].id;
      }
    }

    const isTerminalTool = typeof toolName === 'string' && toolName.startsWith('1p_terminal_');

    const toolStartMetadata: Record<string, unknown> = {
      provider: 'codex',
      source: 'codex_mcp',
      sessionId,
      toolUseFileName: payload.filename,
      toolUseFilePath: toolFilePath,
      isExecuting: true,
    };
    if (argumentsHash) {
      toolStartMetadata.argumentsHash = argumentsHash;
    }
    if (isTerminalTool) {
      toolStartMetadata.isTerminalStream = true;
    }

    if (matchedIndex === -1) {
      this.toolExecutions.push({
        id: resolvedToolId,
        toolName,
        arguments: toolArguments,
        result: null,
        isError: false,
        timestamp: new Date(timestamp),
        metadata: toolStartMetadata,
      });

      safeWrite({
        type: 'tool_start',
        data: {
          id: resolvedToolId,
          toolName,
          arguments: toolArguments,
          timestamp,
          metadata: toolStartMetadata,
        },
      });
    } else {
      const existing = this.toolExecutions[matchedIndex];
      this.toolExecutions[matchedIndex] = {
        ...existing,
        toolName,
        arguments: toolArguments,
        result: existing?.result ?? null,
        isError: existing?.isError ?? false,
        timestamp: new Date(timestamp),
        metadata: {
          ...(existing?.metadata || {}),
          ...toolStartMetadata,
        },
      };
    }

    const toolResponse = toolData.result ?? toolData.response ?? toolData;
    const limitedResultPayload = toolResponse;
    const isError = Boolean(toolData.isError || toolData.error);

    const completionMetadata: Record<string, unknown> = {
      provider: 'codex',
      source: 'codex_mcp',
      sessionId,
      toolUseFileName: payload.filename,
      toolUseFilePath: toolFilePath,
      isExecuting: false,
    };
    if (argumentsHash) {
      completionMetadata.argumentsHash = argumentsHash;
    }
    if (isTerminalTool) {
      completionMetadata.isTerminalStream = true;
    }

    const resolvedIndex =
      matchedIndex >= 0 ? matchedIndex : Math.max(this.toolExecutions.length - 1, 0);

    this.toolExecutions[resolvedIndex] = {
      ...this.toolExecutions[resolvedIndex],
      toolName,
      arguments: toolArguments,
      result: limitedResultPayload,
      isError,
      timestamp: new Date(timestamp),
      metadata: completionMetadata,
      fullToolData: toolData,
    };

    verboseLog('✅ [CodexAdapter] MCP tool execution completed:', toolName);

    const completePayload = {
      id: resolvedToolId,
      toolName,
      arguments: toolArguments,
      result: limitedResultPayload,
      isError,
      timestamp,
      metadata: completionMetadata,
      fullToolData: toolData,
    };

    safeWrite({
      type: 'tool_complete',
      data: completePayload,
    });

    if (completePayload.isError) {
      const errorText =
        extractToolErrorText(toolData.error) ??
        extractToolErrorText(toolResponse) ??
        extractToolErrorText(toolData);

      safeWrite({
        type: 'tool_error',
        data: {
          ...completePayload,
          error: errorText,
          metadata: {
            ...(completePayload.metadata || {}),
            isExecuting: false,
          },
        },
      });
    }

    try {
      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: resolvedToolId,
        content: limitedResultPayload || '',
        arguments: toolArguments,
        is_error: completePayload.isError || false,
        timestamp: new Date(timestamp).toISOString(),
        metadata: {
          provider: 'codex',
          mode: 'one-shot',
        },
      };
      fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
      runtimeState.lastToolLogEntry = toolLogEntry;
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to log MCP tool execution:', error);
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
    const timestampIso = toolState.startedAtIso || new Date().toISOString();
    const startEvent = {
      type: 'tool_start',
      data: {
        id: toolState.id,
        toolName: toolState.toolName,
        arguments: toolState.arguments,
        timestamp: new Date(timestampIso),
        metadata: {
          isExecuting: true,
        },
      },
    };

    this.context.safeWrite({
      ...startEvent,
      data: {
        ...startEvent.data,
        timestamp: timestampIso,
        metadata: {
          ...(startEvent.data.metadata || {}),
          isExecuting: true,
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
    const { safeWrite } = this.context;
    const normalizedResult = this.normalizeCodexResponse(rawResult, toolState.isError ?? false);
    const completedAtIso = toolState.completedAtIso || new Date().toISOString();
    const filePath = toolState.filePath;
    const fileName = toolState.fileName;

    const completeEvent = {
      type: 'tool_result',
      data: {
        isError: Boolean(toolState.isError),
        id: toolState.id,
        toolName: toolState.toolName,
        arguments: toolState.arguments,
        result: normalizedResult,
        timestamp: completedAtIso,
        metadata: {
          isExecuting: false,
          fileName,
          filePath,
        },
      },
    };

    safeWrite({
      ...completeEvent,
      data: {
        ...completeEvent.data,
        timestamp: completedAtIso,
        metadata: {
          ...(completeEvent.data.metadata || {}),
          isExecuting: false,
        },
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
          metadata: {
            ...(completeEvent.data.metadata || {}),
            isExecuting: false,
          },
        },
      });
    }
  }

  handleInvocationEvent(event: any): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { verboseLog, logAssistantMessage, appendAssistantOutput, safeWrite, sessionId } =
      this.context;

    if (event.type === 'session.created') {
      verboseLog('✅ [Codex] Session created:', event.session_id);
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
        appendAssistantOutput(item.text + '\n\n');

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

      if (isMcpToolExecution) {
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

      if (isFileChange) {
        this.handleFileChangeItem(item);
      }

      if (isMcpToolExecution || isFileChange) {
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

        const metadata: Record<string, unknown> = {
          provider: 'codex',
          source: isFileChange
            ? 'codex_file_change'
            : isMcpToolExecution
              ? 'codex_mcp'
              : 'codex_command',
          isExecuting: true,
          sessionId,
        };

        let argumentsHash: string | undefined;
        if (isMcpToolExecution) {
          argumentsHash = computeArgumentsHash(toolArguments);
          if (argumentsHash) {
            metadata.argumentsHash = argumentsHash;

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
            metadata,
          });
        } else {
          this.toolExecutions[existingIndex] = {
            ...this.toolExecutions[existingIndex],
            toolName,
            arguments: toolArguments,
            result: null,
            isError: false,
            timestamp: new Date(timestampIso),
            metadata: {
              ...(this.toolExecutions[existingIndex].metadata || {}),
              ...metadata,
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
            metadata,
          },
        });
        return { handled: true };
      }

      if (isAssistantMessage && typeof item.text === 'string') {
        logAssistantMessage(item.text);
        appendAssistantOutput(item.text + '\n');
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

    const metadata: Record<string, unknown> = {
      provider: 'codex',
      source: 'codex_file_change',
      sessionId,
    };
    metadata.isExecuting = false;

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
        metadata,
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
        metadata: {
          ...(this.toolExecutions[existingIndex].metadata || {}),
          ...metadata,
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
        metadata,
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

    const assistantOutput = this.context.getAssistantOutput();
    const finalMessage = extractFinalCodexMessage(assistantOutput);
    if (finalMessage) {
      const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
      if (finalForEvent.trim()) {
        this.context.safeWrite({ type: 'output', data: `${finalForEvent}\n` });
      }
      return { assistantResponse: finalMessage };
    }

    return undefined;
  }

  private handleBlockedCommandExecution(params: { toolId?: string; commandText?: string }): void {
    const attemptedCommand = params.commandText ? params.commandText.trim() : undefined;
    const guidanceLines = [
      'Direct shell access is disabled in this Aglit session.',
      'Use the MCP terminal tools to run commands instead:',
      '1. Open a terminal with `1p_terminal_open_terminal`.',
      '2. Send commands via `1p_terminal_terminal_type` (include \\n for Enter).',
      '   Use `1p_terminal_file_write` or `1p_terminal_file_update` to edit files directly.',
      '3. Read output with `1p_terminal_view_terminal`.',
      '4. Close terminals with `1p_terminal_close_terminal` when finished.',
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
