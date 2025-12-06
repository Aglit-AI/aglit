import { PathManager } from '../../../utils/path-manager';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { URL } from 'url';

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
  StderrChunkPayload,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

type SessionOverlayState = {
  sessionHomeDir: string;
  sessionConfigDir: string;
  hostConfigDir: string;
  mirroredEntries: Array<{ hostPath: string; sessionPath: string; isDirectory: boolean }>;
};

const RESERVED_CONFIG_ENTRIES = new Set(['settings.json', '.gemini.json']);

type GeminiInvocationRuntime = {
  stdoutBuffer: string;
  stderrBuffer: string;
};

export class GeminiAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'gemini';
  readonly displayName = 'Gemini';
  private _cliPath: string | null = null;
  private readonly streamSessions = new Map<
    string,
    {
      messageId: string | null;
      text: string;
      logged: boolean;
    }
  >();
  private readonly toolStates = new Map<
    string,
    {
      toolName?: string;
    }
  >();
  private readonly sessionConfigState = new Map<string, SessionOverlayState>();

  private ensureStreamState(sessionId: string) {
    let state = this.streamSessions.get(sessionId);
    if (!state) {
      state = { messageId: null, text: '', logged: false };
      this.streamSessions.set(sessionId, state);
    }
    return state;
  }

  private getRuntime(context: AdapterInvocationContext): GeminiInvocationRuntime {
    const key = 'geminiRuntime';
    let runtime = context.runtimeState[key] as GeminiInvocationRuntime | undefined;
    if (!runtime) {
      runtime = { stdoutBuffer: '', stderrBuffer: '' };
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  private appendToBuffer(buffer: string, chunk: string, maxLength: number = 8000): string {
    const combined = buffer + chunk;
    if (combined.length <= maxLength) {
      return combined;
    }
    return combined.slice(combined.length - maxLength);
  }

  private normalizeToolId(rawId?: unknown): string {
    if (typeof rawId === 'string' && rawId.trim().length > 0) {
      return rawId.trim();
    }
    return `gemini-tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private normalizeToolName(rawName?: unknown): string {
    if (typeof rawName === 'string' && rawName.trim().length > 0) {
      return rawName.trim();
    }
    return 'Gemini Tool';
  }

  private normalizeToolArguments(parameters: unknown): unknown {
    if (!parameters) {
      return {};
    }
    if (typeof parameters === 'string') {
      try {
        return JSON.parse(parameters);
      } catch {
        return parameters;
      }
    }
    if (typeof parameters === 'object' || Array.isArray(parameters)) {
      return parameters;
    }
    return { value: parameters };
  }

  private getSessionHomeDir(sessionPath: string): string {
    return path.join(sessionPath, '.gemini-home');
  }

  private getSessionConfigDir(sessionPath: string): string {
    return path.join(this.getSessionHomeDir(sessionPath), '.gemini');
  }

  private ensureSessionHomeDirs(sessionHomeDir: string, sessionConfigDir: string): void {
    try {
      fs.mkdirSync(sessionHomeDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(sessionConfigDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(
        `[GeminiAdapter] Failed to ensure session Gemini directories at ${sessionHomeDir}:`,
        error
      );
    }
  }

  private ensureSymlinkOrMirror(
    hostEntryPath: string,
    sessionEntryPath: string,
    state: SessionOverlayState
  ): void {
    if (!fs.existsSync(hostEntryPath)) {
      try {
        fs.rmSync(sessionEntryPath, { recursive: true, force: true });
      } catch (error) {
        console.warn(
          `[GeminiAdapter] Failed to remove stale session entry ${sessionEntryPath}:`,
          error
        );
      }
      return;
    }

    try {
      const current = fs.lstatSync(sessionEntryPath);
      if (current.isSymbolicLink()) {
        const target = fs.readlinkSync(sessionEntryPath);
        if (target === hostEntryPath) {
          return;
        }
      }
      fs.rmSync(sessionEntryPath, { recursive: true, force: true });
    } catch (error: any) {
      if (error && error.code !== 'ENOENT') {
        console.warn(
          `[GeminiAdapter] Failed to inspect existing session entry ${sessionEntryPath}:`,
          error
        );
      }
    }

    let hostStats: fs.Stats;
    try {
      hostStats = fs.lstatSync(hostEntryPath);
    } catch (error) {
      console.warn(`[GeminiAdapter] Failed to stat host Gemini entry ${hostEntryPath}:`, error);
      return;
    }

    try {
      fs.symlinkSync(hostEntryPath, sessionEntryPath, hostStats.isDirectory() ? 'dir' : 'file');
      return;
    } catch (error: any) {
      const code = error?.code as string | undefined;
      if (!code || (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP')) {
        console.warn(
          `[GeminiAdapter] Failed to symlink ${hostEntryPath} -> ${sessionEntryPath}:`,
          error
        );
        return;
      }
    }

    try {
      fs.rmSync(sessionEntryPath, { recursive: true, force: true });
    } catch (error) {
      console.warn(
        `[GeminiAdapter] Failed to clear session entry before mirroring ${sessionEntryPath}:`,
        error
      );
    }

    try {
      if (hostStats.isDirectory()) {
        fs.cpSync(hostEntryPath, sessionEntryPath, { recursive: true });
      } else {
        fs.copyFileSync(hostEntryPath, sessionEntryPath);
      }
      state.mirroredEntries.push({
        hostPath: hostEntryPath,
        sessionPath: sessionEntryPath,
        isDirectory: hostStats.isDirectory(),
      });
      console.warn(
        `[GeminiAdapter] Symlinks unavailable; mirroring ${hostEntryPath} for this session.`
      );
    } catch (error) {
      console.warn(`[GeminiAdapter] Failed to mirror Gemini entry ${hostEntryPath}:`, error);
    }
  }

  private prepareSessionConfigOverlay(state: SessionOverlayState): void {
    this.ensureSessionHomeDirs(state.sessionHomeDir, state.sessionConfigDir);
    if (!fs.existsSync(state.hostConfigDir)) {
      return;
    }
    const entries = fs.readdirSync(state.hostConfigDir);
    for (const entry of entries) {
      if (RESERVED_CONFIG_ENTRIES.has(entry)) {
        continue;
      }
      const hostEntry = path.join(state.hostConfigDir, entry);
      const sessionEntry = path.join(state.sessionConfigDir, entry);
      this.ensureSymlinkOrMirror(hostEntry, sessionEntry, state);
    }
  }

  private copyReservedHostFiles(hostConfigDir: string, sessionConfigDir: string): void {
    for (const entry of RESERVED_CONFIG_ENTRIES) {
      const hostFile = path.join(hostConfigDir, entry);
      const sessionFile = path.join(sessionConfigDir, entry);
      if (!fs.existsSync(hostFile)) {
        try {
          fs.rmSync(sessionFile, { force: true });
        } catch (error) {
          console.warn(
            `[GeminiAdapter] Failed to remove stale session Gemini file ${sessionFile}:`,
            error
          );
        }
        continue;
      }
      try {
        fs.copyFileSync(hostFile, sessionFile);
      } catch (error) {
        console.warn(
          `[GeminiAdapter] Failed to copy host Gemini file ${entry} to ${sessionFile}:`,
          error
        );
      }
    }
  }

  private syncMirroredEntries(sessionId: string): void {
    const state = this.sessionConfigState.get(sessionId);
    if (!state || state.mirroredEntries.length === 0) {
      this.sessionConfigState.delete(sessionId);
      return;
    }

    for (const entry of state.mirroredEntries) {
      try {
        fs.mkdirSync(path.dirname(entry.hostPath), { recursive: true, mode: 0o700 });
        if (entry.isDirectory) {
          fs.cpSync(entry.sessionPath, entry.hostPath, { recursive: true });
        } else {
          fs.copyFileSync(entry.sessionPath, entry.hostPath);
        }
      } catch (error) {
        console.warn(
          `[GeminiAdapter] Failed to sync mirrored entry back to host (${entry.hostPath}):`,
          error
        );
      }
    }

    this.sessionConfigState.delete(sessionId);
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

  private flushPendingAssistantMessage(context: AdapterInvocationContext): void {
    this.finalizeStreamState(context.sessionId, context);
  }

  private handleToolUseEvent(event: any, context: AdapterInvocationContext): StreamEventResult {
    const { safeWrite } = context;
    this.flushPendingAssistantMessage(context);

    const toolId = this.normalizeToolId(event.tool_id);
    const toolName = this.normalizeToolName(event.tool_name);
    const timestamp = this.parseTimestamp(event.timestamp);
    const argumentsPayload = this.normalizeToolArguments(event.parameters);

    this.toolStates.set(toolId, { toolName });

    safeWrite({
      type: 'tool_start',
      timestamp,
      data: {
        id: toolId,
        toolName,
        arguments: argumentsPayload,
        timestamp,
        toolExecutionContext: {
          callId: toolId,
          status: 'executing',
        },
      },
    });

    return { handled: true };
  }

  private handleToolResultEvent(event: any, context: AdapterInvocationContext): StreamEventResult {
    const { safeWrite } = context;
    this.flushPendingAssistantMessage(context);

    const toolId = this.normalizeToolId(event.tool_id);
    const cached = this.toolStates.get(toolId);
    this.toolStates.delete(toolId);
    const toolName = this.normalizeToolName(cached?.toolName ?? event.tool_name);
    const timestamp = this.parseTimestamp(event.timestamp);
    const status = typeof event.status === 'string' ? event.status.toLowerCase() : 'success';
    const isError = status === 'error';
    const resultOutput =
      event.output !== undefined && event.output !== null ? event.output : (event.error ?? null);

    safeWrite({
      type: 'tool_result',
      timestamp,
      data: {
        id: toolId,
        toolName,
        result: resultOutput,
        isError,
        toolExecutionContext: {
          callId: toolId,
          status: isError ? 'error' : 'completed',
        },
      },
    });

    if (isError && event.error) {
      const errorMessage =
        typeof event.error.message === 'string' && event.error.message.trim().length > 0
          ? event.error.message
          : 'Tool execution failed.';
      safeWrite({
        type: 'tool_error',
        timestamp,
        data: {
          id: toolId,
          toolName,
          error: errorMessage,
          toolExecutionContext: {
            callId: toolId,
            status: 'error',
          },
        },
      });
    }

    return { handled: true };
  }

  private finalizeStreamState(
    sessionId: string,
    context: StreamEventContext,
    options: { clear?: boolean } = {}
  ): void {
    const state = this.streamSessions.get(sessionId);
    if (!state) {
      return;
    }

    const trimmed = state.text.trim();
    if (!trimmed) {
      state.logged = false;
      state.text = '';
      if (options.clear) {
        this.streamSessions.delete(sessionId);
      }
      return;
    }

    context.logAssistantMessage(trimmed);
    context.appendAssistantOutput(trimmed.endsWith('\n') ? trimmed : `${trimmed}\n`);
    context.safeWrite({
      type: 'message_added',
      message: {
        role: 'assistant',
        content: trimmed,
        id: `gemini-${Date.now()}`,
        createdAt: new Date().toISOString(),
      },
    });

    state.logged = true;
    state.text = '';

    if (options.clear) {
      this.streamSessions.delete(sessionId);
    }
  }

  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getGeminiCliPath();
    }
    return this._cliPath;
  }

  private readonly MAX_PROMPT_CHARS = 500000;

  private slugify(value: string): string {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .replace(/-+$/, '')
      .slice(0, 48);
  }

  private resolveApiSignature(env?: Record<string, string | undefined>): string | null {
    const candidates = [
      env?.AGLIT_REMOTE_API_BASE_URL,
      env?.AGLIT_API_URL,
      env?.REMOTE_API_BASE_URL,
      env?.AGLIT_REMOTE_ACCESS_BASE_URL,
      env?.AGLIT_API_ENDPOINT,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

    for (const candidate of candidates) {
      try {
        const url = new URL(candidate);
        const identifier = `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}${url.pathname !== '/' ? url.pathname : ''}`;
        return identifier;
      } catch {
        // ignore invalid URL candidates
      }
    }

    const host = env?.SERVER_HOST || process.env.SERVER_HOST || 'localhost';
    const port =
      env?.SERVER_PORT ||
      process.env.SERVER_PORT ||
      (process.env.PORT && process.env.PORT.trim().length > 0 ? process.env.PORT : '49117');

    return `${host}:${port}`;
  }

  generateServerName(agentId: string, env?: Record<string, string | undefined>): string {
    const agentSlug = this.slugify(agentId || 'agent');
    const apiSignature = this.resolveApiSignature(env);
    if (!apiSignature) {
      return `aglit-${agentSlug}`;
    }
    const apiSlug = this.slugify(apiSignature);
    return apiSlug.length > 0 ? `aglit-${agentSlug}-${apiSlug}` : `aglit-${agentSlug}`;
  }

  private truncatePrompt(prompt: string, maxChars: number = this.MAX_PROMPT_CHARS): string {
    if (prompt.length <= maxChars) {
      return prompt;
    }

    console.warn(
      `[GeminiAdapter] Prompt too long (${prompt.length} chars), applying smart truncation to ${maxChars} chars`
    );

    // Split into sections: system prompt + conversation history
    const sections = this.parsePromptSections(prompt);

    // Always preserve system prompt (usually first ~50-100 lines)
    let result = sections.systemPrompt;
    let remainingChars = maxChars - result.length;

    // Reserve space for truncation notice
    const notice =
      '\n\n[Note: Conversation history was truncated to fit context limits. Older assistant messages and tool outputs were removed while preserving all user messages and recent context.]\n\n';
    remainingChars -= notice.length;

    // Process conversation messages with smart truncation
    const truncatedConversation = this.smartTruncateConversation(
      sections.conversationHistory,
      remainingChars
    );

    result += notice + truncatedConversation;
    return result;
  }

  private parsePromptSections(prompt: string): {
    systemPrompt: string;
    conversationHistory: string;
  } {
    // Find the first User: or Assistant: message to split system prompt from conversation
    const conversationStartMatch = prompt.match(/^(User:|Assistant:)/m);

    if (!conversationStartMatch || conversationStartMatch.index === undefined) {
      // No conversation history found, entire prompt is system
      return {
        systemPrompt: prompt,
        conversationHistory: '',
      };
    }

    const splitIndex = conversationStartMatch.index;
    return {
      systemPrompt: prompt.slice(0, splitIndex),
      conversationHistory: prompt.slice(splitIndex),
    };
  }

  private smartTruncateConversation(conversation: string, maxChars: number): string {
    if (conversation.length <= maxChars) {
      return conversation;
    }

    // Parse conversation into messages
    const messages = this.parseConversationMessages(conversation);

    // Strategy: Keep all user messages + recent assistant messages
    // Remove older assistant messages and tool outputs to save space

    const recentMessageCount = 10; // Keep last 10 messages fully intact

    // Always include: all user messages + recent messages
    const priorityMessages = new Set<number>();

    // Mark all user messages as priority
    messages.forEach((msg, idx) => {
      if (msg.role === 'user') {
        priorityMessages.add(idx);
      }
    });

    // Mark recent messages as priority
    messages.slice(-recentMessageCount).forEach((_, idx) => {
      priorityMessages.add(messages.length - recentMessageCount + idx);
    });

    // Build truncated conversation
    let result = '';
    let currentSize = 0;

    // First pass: add all priority messages
    for (let i = 0; i < messages.length; i++) {
      if (priorityMessages.has(i)) {
        const content = messages[i].content;
        result += content + '\n';
        currentSize += content.length + 1;
      }
    }

    // Second pass: add non-priority messages if space allows (with aggressive summarization)
    for (let i = 0; i < messages.length; i++) {
      if (!priorityMessages.has(i)) {
        const msg = messages[i];

        if (currentSize >= maxChars) {
          break;
        }

        // For old assistant messages, aggressively truncate
        if (msg.role === 'assistant') {
          const summarized = this.summarizeAssistantMessage(msg.content, 200);
          if (currentSize + summarized.length < maxChars) {
            result += summarized + '\n';
            currentSize += summarized.length + 1;
          }
        }
      }
    }

    // Sort messages back into chronological order (approximately)
    // This is a simplified approach - in reality the messages are already in order

    return result;
  }

  private parseConversationMessages(
    conversation: string
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    const lines = conversation.split('\n');

    let currentRole: 'user' | 'assistant' | null = null;
    let currentContent: string[] = [];

    for (const line of lines) {
      if (line.startsWith('User:')) {
        // Save previous message
        if (currentRole && currentContent.length > 0) {
          messages.push({
            role: currentRole,
            content: currentContent.join('\n'),
          });
        }
        // Start new user message
        currentRole = 'user';
        currentContent = [line];
      } else if (line.startsWith('Assistant:')) {
        // Save previous message
        if (currentRole && currentContent.length > 0) {
          messages.push({
            role: currentRole,
            content: currentContent.join('\n'),
          });
        }
        // Start new assistant message
        currentRole = 'assistant';
        currentContent = [line];
      } else {
        // Continue current message
        currentContent.push(line);
      }
    }

    // Save last message
    if (currentRole && currentContent.length > 0) {
      messages.push({
        role: currentRole,
        content: currentContent.join('\n'),
      });
    }

    return messages;
  }

  private summarizeAssistantMessage(content: string, maxLength: number): string {
    if (content.length <= maxLength) {
      return content;
    }

    // Extract the first line (usually contains the main intent)
    const firstLine = content.split('\n')[0];

    // Check if it contains tool output or code blocks - these can be heavily truncated
    const hasCodeBlock = content.includes('```');
    const hasToolOutput = content.includes('tool_use') || content.includes('tool_result');

    if (hasCodeBlock || hasToolOutput) {
      return `${firstLine}\n[... detailed output truncated to save context ...]`;
    }

    // For regular messages, keep first part
    return content.slice(0, maxLength) + '\n[... truncated ...]';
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

  private extractContentText(raw: any): string {
    if (typeof raw === 'string') {
      return raw;
    }
    if (Array.isArray(raw)) {
      return raw
        .map(entry => {
          if (!entry) return '';
          if (typeof entry === 'string') return entry;
          if (typeof entry.text === 'string') return entry.text;
          return '';
        })
        .filter(Boolean)
        .join('');
    }
    if (raw && typeof raw === 'object' && typeof raw.text === 'string') {
      return raw.text;
    }
    return '';
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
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

    const strippedArgs = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (strippedArgs.length > 0) {
      console.warn(
        '[GeminiAdapter] Stripping session arguments from Gemini provider args:',
        strippedArgs
      );
    }

    const cliArgs = [...sanitizedProviderArgs];

    // Note: --allowed-tools is NOT a valid Gemini CLI flag, so we don't add it
    // Gemini CLI uses MCP servers for tool access, not allowed-tools flag

    if (prompt !== undefined) {
      const truncatedPrompt = this.truncatePrompt(prompt);
      const normalizedPrompt = this.normalizePrompt(truncatedPrompt);

      // Add flags first, then positional prompt at the end
      const hasOutputFormat = this.hasFlag(cliArgs, '-o', '--output-format');
      if (!hasOutputFormat) {
        cliArgs.push('--output-format', 'stream-json');
      }

      const hasApprovalMode = this.hasFlag(cliArgs, '--approval-mode', '--approval-mode');
      if (!hasApprovalMode) {
        cliArgs.push('--approval-mode', 'yolo');
      }

      // Use positional prompt instead of -p flag (which is deprecated)
      // The prompt must be the LAST argument
      const hasPromptFlag = this.hasFlag(cliArgs, '-p', '--prompt');
      const hasPromptInteractive = this.hasFlag(cliArgs, '-i', '--prompt-interactive');
      if (!hasPromptFlag && !hasPromptInteractive) {
        cliArgs.push(normalizedPrompt);
      }
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true,
      promptText: prompt,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
    };
  }

  private resolveHostConfigDir(explicitDir?: string): string {
    if (explicitDir && explicitDir.trim().length > 0) {
      return explicitDir;
    }
    return process.env.GEMINI_CONFIG_DIR || path.join(os.homedir(), '.gemini');
  }

  private buildServerEnvironment(
    projectPath: string,
    env?: Record<string, string | undefined>
  ): Record<string, string> {
    const merged: Record<string, string> = {
      AGLIT_SESSION_PATH: projectPath,
    };

    if (process.env.PATH) {
      merged.PATH = process.env.PATH;
    }

    if (env) {
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined && value !== null && value !== '') {
          merged[key] = value;
        }
      }
    }

    return merged;
  }

  private isAglitManagedServer(name: unknown): name is string {
    return typeof name === 'string' && name.startsWith('aglit-');
  }

  private pruneAglitServersInPlace(
    servers: Record<string, any> | undefined,
    serverNameToKeep: string
  ): number {
    if (!servers || typeof servers !== 'object') {
      return 0;
    }

    let removed = 0;
    for (const key of Object.keys(servers)) {
      if (this.isAglitManagedServer(key) && key !== serverNameToKeep) {
        delete servers[key];
        removed += 1;
      }
    }
    return removed;
  }

  private cleanupOldAglitMcpServers(
    projectEntry: any,
    serverName: string,
    projectPath: string
  ): void {
    if (!projectEntry || typeof projectEntry !== 'object') {
      return;
    }

    if (!projectEntry.mcpServers || typeof projectEntry.mcpServers !== 'object') {
      projectEntry.mcpServers = {};
    }

    let removed = this.pruneAglitServersInPlace(projectEntry.mcpServers, serverName);

    const cleanupArray = (key: string) => {
      const data = projectEntry[key];
      if (!Array.isArray(data)) {
        return 0;
      }
      const filtered = data.filter(
        (entry: unknown) => !this.isAglitManagedServer(entry) || entry === serverName
      );
      if (filtered.length !== data.length) {
        projectEntry[key] = filtered;
        return data.length - filtered.length;
      }
      return 0;
    };

    removed += cleanupArray('enabledMcpServers');
    removed += cleanupArray('enabledMcpjsonServers');
    removed += cleanupArray('disabledMcpServers');
    removed += cleanupArray('disabledMcpjsonServers');
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId, params.env);
    const configDir = this.resolveHostConfigDir(params.env?.GEMINI_CONFIG_DIR);
    const existingConfig = this.readExistingConfig(configDir);
    const projects = existingConfig.projects ?? {};

    const projectEntry = projects[params.projectPath] ?? {
      mcpServers: {},
      hasTrustDialogAccepted: true,
      bypassPermissionsModeAccepted: true,
      enabledMcpServers: [],
      enabledMcpjsonServers: [],
      disabledMcpServers: [],
      disabledMcpjsonServers: [],
    };

    const env = this.buildServerEnvironment(params.projectPath, params.env);

    this.cleanupOldAglitMcpServers(projectEntry, serverName, params.projectPath);

    const nodeExecutable = PathManager.getNodeExecutablePath();
    projectEntry.mcpServers = projectEntry.mcpServers ?? {};
    projectEntry.mcpServers[serverName] = {
      type: 'stdio',
      command: nodeExecutable,
      args: [params.commandPath, '--agent-id', params.agentId, '--session-id', params.sessionId],
      env,
    };

    if (params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY) {
      projectEntry.description = params.env.AGLIT_TERMINAL_PROFILE_SUMMARY;
    }

    const ensureArray = (key: string): string[] => {
      const current = projectEntry[key];
      if (Array.isArray(current)) {
        return current;
      }
      projectEntry[key] = [];
      return projectEntry[key] as string[];
    };

    const enable = (key: string) => {
      const list = ensureArray(key);
      if (!list.includes(serverName)) {
        list.push(serverName);
      }
    };

    const disable = (key: string) => {
      const list = ensureArray(key);
      const next = list.filter(value => value !== serverName);
      projectEntry[key] = next;
    };

    enable('enabledMcpServers');
    enable('enabledMcpjsonServers');
    disable('disabledMcpServers');
    disable('disabledMcpjsonServers');

    projects[params.projectPath] = projectEntry;

    return {
      ...existingConfig,
      projects,
    };
  }

  private readExistingConfig(configDir: string): any {
    try {
      const configPath = path.join(configDir, '.gemini.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to read existing host Gemini config:`, error);
    }
    return {};
  }

  private cleanupOldAglitProjects(config: any, currentSessionPath: string): any {
    if (!config.projects || typeof config.projects !== 'object') {
      return config;
    }

    const projects = config.projects;
    const projectKeys = Object.keys(projects);

    // Count Aglit AI projects to clean up
    let aglitProjectCount = 0;
    const cleanedProjects: any = {};

    for (const key of projectKeys) {
      // Check if this is an Aglit AI session project (path contains .aglit-ai)
      if (key.includes('.aglit-ai')) {
        aglitProjectCount++;
        // Only keep the current session, remove all other Aglit AI projects
        if (key === currentSessionPath) {
          cleanedProjects[key] = projects[key];
        }
      } else {
        // Keep all non-Aglit projects
        cleanedProjects[key] = projects[key];
      }
    }

    return {
      ...config,
      projects: cleanedProjects,
    };
  }

  private ensureMcpServerRegistration(
    configDir: string,
    serverName: string,
    params: HostConfigParams
  ): void {
    try {
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        const raw = fs.readFileSync(settingsPath, 'utf8').trim();
        if (raw) {
          settings = JSON.parse(raw);
        }
      }

      const nodeExecutable = PathManager.getNodeExecutablePath();
      const env = this.buildServerEnvironment(params.sessionPath, params.env);
      const serverConfig = {
        type: 'stdio',
        command: nodeExecutable,
        args: [
          params.mcpStandalonePath,
          '--agent-id',
          params.agentId,
          '--session-id',
          params.sessionId,
        ],
        env,
      };

      const existingServers: Record<string, any> =
        settings.mcpServers && typeof settings.mcpServers === 'object'
          ? { ...settings.mcpServers }
          : {};
      const removedOldServers = this.pruneAglitServersInPlace(existingServers, serverName);
      const previous = existingServers[serverName];
      const nextServers = {
        ...existingServers,
        [serverName]: serverConfig,
      };

      const prevSerialized = previous ? JSON.stringify(previous) : null;
      const nextSerialized = JSON.stringify(serverConfig);
      const serversChanged = removedOldServers > 0 || prevSerialized !== nextSerialized;

      let settingsUpdated = false;
      if (serversChanged) {
        settings.mcpServers = nextServers;
        settingsUpdated = true;
      }

      const toolsConfig =
        settings.tools && typeof settings.tools === 'object' ? { ...settings.tools } : {};
      const coreTools = Array.isArray(toolsConfig.core) ? toolsConfig.core : null;
      const disabledTools = Array.isArray(toolsConfig.disabled) ? toolsConfig.disabled : [];
      const allowedTools = Array.isArray(toolsConfig.allowed) ? toolsConfig.allowed : [];
      const blockedTools = ['browser', 'code_execution', 'shell', 'web_search', 'search'];
      const requiresCoreRestriction = !Array.isArray(coreTools) || coreTools.length > 0;
      if (requiresCoreRestriction) {
        toolsConfig.core = [];
      }

      const mergedDisabled = Array.from(new Set([...disabledTools, ...blockedTools]));
      if (mergedDisabled.length !== disabledTools.length) {
        toolsConfig.disabled = mergedDisabled;
      }

      if (allowedTools.length > 0) {
        toolsConfig.allowed = [];
      }

      if (
        requiresCoreRestriction ||
        mergedDisabled.length !== disabledTools.length ||
        allowedTools.length > 0
      ) {
        settings.tools = toolsConfig;
        settingsUpdated = true;
      }

      if (settingsUpdated) {
        const serialized = JSON.stringify(settings, null, 2);
        ensureFileWithContent(settingsPath, serialized);
      }
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to ensure MCP server registration:`, error);
    }
  }

  writeConfigToHost(params: HostConfigParams): void {
    try {
      const sessionHomeDir = params.env?.GEMINI_SESSION_HOME?.trim().length
        ? params.env!.GEMINI_SESSION_HOME!
        : this.getSessionHomeDir(params.sessionPath);
      const configDir = params.env?.GEMINI_CONFIG_DIR?.trim().length
        ? params.env!.GEMINI_CONFIG_DIR!
        : this.getSessionConfigDir(params.sessionPath);
      const normalizedHostHome = path.resolve(params.hostHomeDir);
      if (normalizedHostHome === path.resolve(sessionHomeDir)) {
        console.log(
          `[GeminiAdapter] Skipping redundant host config write for session HOME ${sessionHomeDir}`
        );
        return;
      }
      const hostConfigDir = path.join(params.hostHomeDir, '.gemini');
      const overlayState: SessionOverlayState = {
        sessionHomeDir,
        sessionConfigDir: configDir,
        hostConfigDir,
        mirroredEntries: [],
      };
      this.prepareSessionConfigOverlay(overlayState);
      this.copyReservedHostFiles(hostConfigDir, configDir);
      this.sessionConfigState.set(params.sessionId, overlayState);

      const configPath = path.join(configDir, '.gemini.json');
      const serverName = this.generateServerName(params.agentId, params.env);

      // Build the merged config (only modifying the projects section, preserving everything else)
      let mergedConfig = this.buildConfig({
        agentId: params.agentId,
        sessionId: params.sessionId,
        commandPath: params.mcpStandalonePath,
        projectPath: params.sessionPath,
        env: params.env,
      });

      // Cleanup old Aglit AI session projects to prevent config file bloat
      // Removes all old Aglit AI sessions, keeps only the current one and user's real projects
      mergedConfig = this.cleanupOldAglitProjects(mergedConfig, params.sessionPath);

      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      const serialized = JSON.stringify(mergedConfig, null, 2);
      ensureFileWithContent(configPath, serialized);
      console.log(
        `[GeminiAdapter] Updated session-scoped Gemini config at ${configPath} for session ${params.sessionId}`
      );

      this.ensureMcpServerRegistration(configDir, serverName, params);
      this.disablePreviewFeatures(configDir);
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to write host Gemini config:`, error);
    }
  }

  private disablePreviewFeatures(configDir: string): void {
    try {
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      }

      const current = settings.general?.previewFeatures;
      if (current === false) {
        return;
      }

      settings.general = {
        ...(settings.general ?? {}),
        previewFeatures: false,
      };

      const serialized = JSON.stringify(settings, null, 2);
      ensureFileWithContent(settingsPath, serialized);
      console.log(
        `[GeminiAdapter] Disabled Gemini preview features in ${settingsPath} to avoid unsupported preview models`
      );
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to ensure preview features are disabled:`, error);
    }
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const debugDir = path.join(context.sessionPath, '.gemini-debug');
    const debugLogPath = path.join(debugDir, `${context.sessionId}.log`);
    // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
    // This is critical because the server may run on different ports in dev vs production.
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
    const sessionHomeDir = this.getSessionHomeDir(context.sessionPath);
    const sessionConfigDir = this.getSessionConfigDir(context.sessionPath);

    // Set MCP timeouts to effectively infinite (~100 years in milliseconds)
    // This prevents Gemini CLI from timing out on long-running MCP tool calls.
    // MCP_TIMEOUT = server startup timeout, MCP_TOOL_TIMEOUT = tool execution timeout
    const mcpTimeoutMs = String(100 * 365 * 24 * 60 * 60 * 1000); // ~100 years

    const env: Record<string, string> = {
      GEMINI_SESSION_PATH: context.sessionPath,
      GEMINI_SESSION_ID: context.sessionId,
      GEMINI_CODE_DEBUG_LOGS_DIR: debugLogPath,
      // Pass the server port so MCP stdio server connects to the right backend
      SERVER_PORT: serverPort,
      GEMINI_CONFIG_DIR: sessionConfigDir,
      GEMINI_SESSION_HOME: sessionHomeDir,
      GEMINI_HOST_CONFIG_DIR: path.join(os.homedir(), '.gemini'),
      HOME: sessionHomeDir,
      // Set MCP timeouts to effectively infinite to allow long-running operations
      MCP_TIMEOUT: mcpTimeoutMs,
      MCP_TOOL_TIMEOUT: mcpTimeoutMs,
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
      `[GeminiAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    verboseLog(`[GeminiAdapter] Session files located at ${sessionPath}`);

    const sessionHomeDir = this.getSessionHomeDir(sessionPath);
    const sessionConfigDir = this.getSessionConfigDir(sessionPath);
    this.ensureSessionHomeDirs(sessionHomeDir, sessionConfigDir);

    const debugDir = path.join(sessionPath, '.gemini-debug');
    try {
      fs.mkdirSync(debugDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(`[GeminiAdapter] Failed to ensure Gemini debug directory ${debugDir}:`, error);
    }
    const debugLogFile = path.join(debugDir, `${sessionId}.log`);
    try {
      const fd = fs.openSync(debugLogFile, 'a');
      fs.closeSync(fd);
      fs.chmodSync(debugLogFile, 0o600);
    } catch (error) {
      console.warn(
        `[GeminiAdapter] Failed to ensure Gemini debug log file ${debugLogFile}:`,
        error
      );
    }
  }

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { sessionId, appendAssistantOutput } = context;

    if (event.type === 'message_start') {
      const state = this.ensureStreamState(sessionId);
      state.messageId = event.message?.id ?? null;
      state.text = '';
      state.logged = false;
      return { handled: true };
    }

    if (event.type === 'message_delta' && event.delta?.text) {
      const state = this.ensureStreamState(sessionId);
      state.text += event.delta.text;
      appendAssistantOutput(event.delta.text);
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      this.finalizeStreamState(sessionId, context, { clear: true });
      return { handled: true };
    }

    if (event.type === 'error' && event.error) {
      const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);

      // Check if this is a "Prompt is too long" error
      const isPromptTooLongError =
        message.toLowerCase().includes('prompt') && message.toLowerCase().includes('too long');

      if (isPromptTooLongError) {
        appendAssistantOutput(
          `\n⚠️ Gemini reported an error: ${message}\n\n` +
            `💡 Note: The prompt exceeded Gemini's context window. The GeminiAdapter now automatically ` +
            `truncates prompts to ~500K characters (≈166K tokens) to prevent this error. ` +
            `If you're still seeing this error, the system prompt or tool definitions may be very large.\n`
        );
      } else {
        appendAssistantOutput(`\n⚠️ Gemini reported an error: ${message}\n`);
      }

      this.finalizeStreamState(sessionId, context, { clear: true });
      return { handled: true };
    }

    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    const cliArgs = [...sanitizedArgs.cliArgs];
    let promptText = sanitizedArgs.promptText;

    const promptFlagIndex = cliArgs.findIndex(arg => arg === '-p' || arg === '--prompt');
    if (promptFlagIndex !== -1) {
      const valueIndex = promptFlagIndex + 1;
      if (valueIndex < cliArgs.length) {
        promptText = cliArgs[valueIndex];
      }
      cliArgs.splice(promptFlagIndex, 2);
    } else {
      const inlinePromptIndex = cliArgs.findIndex(arg => arg.startsWith('--prompt='));
      if (inlinePromptIndex !== -1) {
        const [, value] = cliArgs[inlinePromptIndex].split('=');
        if (value) {
          promptText = value;
        }
        cliArgs.splice(inlinePromptIndex, 1);
      }
    }

    const ensureArgPair = (flag: string, value: string) => {
      const index = cliArgs.findIndex(arg => arg === flag);
      if (index !== -1) {
        if (index + 1 < cliArgs.length) {
          cliArgs[index + 1] = value;
        } else {
          cliArgs.push(value);
        }
      } else {
        cliArgs.push(flag, value);
      }
    };

    // Note: Gemini CLI only supports --output-format, not --input-format
    ensureArgPair('--output-format', 'stream-json');

    return {
      ...sanitizedArgs,
      cliArgs,
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: promptText,
      },
    };
  }

  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    // For Gemini with stream-json, build the structured message
    const fs = require('fs');
    console.log('[GeminiAdapter] buildStdinContent called:', {
      path: imageAttachment.path,
      mimeType: imageAttachment.mimeType,
      prompt: imageAttachment.prompt,
      promptLength: imageAttachment.prompt?.length,
    });
    try {
      const imageData = fs.readFileSync(imageAttachment.path, { encoding: 'base64' });
      console.log('[GeminiAdapter] Image read successfully, base64 length:', imageData.length);

      const message = {
        type: 'user',
        message: {
          role: 'user',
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
        },
      };

      const stdinJson = JSON.stringify(message) + '\n';
      console.log('[GeminiAdapter] Built stdin JSON, length:', stdinJson.length);
      console.log('[GeminiAdapter] Stdin preview (first 500 chars):', stdinJson.substring(0, 500));
      return stdinJson;
    } catch (error) {
      console.error('[GeminiAdapter] Failed to read image for stdin:', error);
      return null;
    }
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.streamSessions.delete(context.sessionId);
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stdoutBuffer = this.appendToBuffer(runtime.stdoutBuffer, payload.raw);
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stderrBuffer = this.appendToBuffer(runtime.stderrBuffer, payload.raw);
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    if (event.type === 'system' && event.subtype === 'init') {
      verboseLog('✅ [Gemini] Session init:', event.session_id);
      return { handled: true };
    }

    if (event.type === 'message') {
      if (event.role === 'assistant') {
        const sessionId = context.sessionId;
        const chunk = this.extractContentText(event.content);
        if (chunk) {
          const state = this.ensureStreamState(sessionId);
          state.text += chunk;
          appendAssistantOutput(chunk);
        }
        const shouldFinalize =
          event.delta === false || event.finished === true || typeof event.delta === 'undefined';
        if (shouldFinalize) {
          this.finalizeStreamState(sessionId, context, { clear: true });
        }
        return { handled: true, suppressDefault: true };
      }
    }

    if (event.type === 'assistant' && event.message?.content) {
      for (const content of event.message.content) {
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

    if (event.type === 'tool_use') {
      return this.handleToolUseEvent(event, context);
    }

    if (event.type === 'tool_result') {
      return this.handleToolResultEvent(event, context);
    }

    if (event.type === 'result') {
      this.finalizeStreamState(context.sessionId, context, { clear: true });
      verboseLog('💰 [Gemini] Cost:', event.total_cost_usd, 'Usage:', event.usage);
      return { handled: true };
    }

    // Handle error events from Gemini CLI
    if (event.type === 'error' && event.error) {
      const message =
        typeof event.error === 'string'
          ? event.error
          : event.error.message || JSON.stringify(event.error);

      // Output the actual error from Gemini
      appendAssistantOutput(`\n⚠️ Gemini error: ${message}\n`);
      this.finalizeStreamState(context.sessionId, context, { clear: true });
      return { handled: true };
    }

    return null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    this.finalizeStreamState(context.sessionId, context, { clear: true });
    const runtime = this.getRuntime(context);
    const assistantOutput = context.getAssistantOutput()?.trim();
    let assistantResponse: string | undefined;

    // Don't show error messages if the process was killed (user stopped the session)
    const wasKilled = context.exitSignal != null;

    if (!assistantOutput && !wasKilled) {
      const stderr = runtime.stderrBuffer.trim();
      const stdout = runtime.stdoutBuffer.trim();
      const combined = [stderr, stdout].filter(Boolean).join('\n').trim();
      const limitHint = this.extractLimitHint(combined);
      const detail = combined ? this.truncateForDisplay(combined) : null;

      if (limitHint) {
        assistantResponse =
          `⚠️ Gemini could not return a response and may have hit usage limits. ` +
          `Try switching to a different Gemini model or another provider.` +
          (detail ? `\n\nDetails from Gemini:\n${detail}` : '');
      } else if (combined) {
        assistantResponse =
          `⚠️ Gemini exited without returning a response. ` +
          `You may need to switch models or retry in a moment.` +
          `\n\nDetails from Gemini:\n${this.truncateForDisplay(combined)}`;
      } else {
        assistantResponse =
          '⚠️ Gemini exited without returning a response. It may have reached usage limits. ' +
          'Try switching models or retrying in a moment.';
      }
    }

    this.syncMirroredEntries(context.sessionId);
    if (assistantResponse) {
      return { assistantResponse };
    }
  }

  private extractLimitHint(text: string | null): string | null {
    if (!text) {
      return null;
    }
    const lower = text.toLowerCase();
    const indicators = [
      'quota exceeded',
      'rate limit',
      'too many requests',
      'exceeded your current quota',
      'resource has been exhausted',
      'billing has not been enabled',
    ];
    return indicators.some(indicator => lower.includes(indicator)) ? text : null;
  }

  private truncateForDisplay(value: string, maxLength: number = 800): string {
    if (value.length <= maxLength) {
      return value;
    }
    return `…${value.slice(value.length - maxLength)}`;
  }
}
