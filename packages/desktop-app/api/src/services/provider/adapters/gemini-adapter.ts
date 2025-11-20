import { PathManager } from '../../../utils/path-manager';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { URL } from 'url';

import type { ProviderIdentifier } from '../provider-invocation-service';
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

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

export class GeminiAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'gemini';
  readonly displayName = 'Gemini';
  private _cliPath: string | null = null;
  private readonly pendingTools = new Map<
    string,
    {
      toolName: string;
      arguments: any;
      startedAtIso: string;
    }
  >();
  private readonly streamSessions = new Map<
    string,
    {
      messageId: string | null;
      text: string;
      logged: boolean;
    }
  >();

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

    console.log(
      `[GeminiAdapter] Smart truncation complete: ${prompt.length} → ${result.length} chars`
    );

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

    console.log(
      `[GeminiAdapter] Conversation has ${messages.length} messages (${messages.filter(m => m.role === 'user').length} user, ${messages.filter(m => m.role === 'assistant').length} assistant)`
    );

    // Strategy: Keep all user messages + recent assistant messages
    // Remove older assistant messages and tool outputs to save space

    const recentMessageCount = 10; // Keep last 10 messages fully intact
    const userMessages = messages.filter(m => m.role === 'user');
    const recentMessages = messages.slice(-recentMessageCount);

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

  private extractToolId(payload: any): string {
    const candidates = [payload?.tool_use_id, payload?.toolUseId, payload?.tool_id, payload?.id]
      .filter(value => typeof value === 'string' && value.trim().length > 0)
      .map(value => value!.trim());

    if (candidates.length > 0) {
      return candidates[0];
    }
    return `gemini-tool-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  private extractToolName(payload: any): string {
    const candidates = [
      payload?.name,
      payload?.tool_name,
      payload?.toolName,
      payload?.functionName,
      payload?.function_call?.name,
    ].filter(value => typeof value === 'string' && value.trim().length > 0);

    if (candidates.length > 0) {
      return candidates[0]!.trim();
    }
    return 'tool';
  }

  private normalizeToolArguments(raw: any): any {
    if (raw === null || typeof raw === 'undefined') {
      return {};
    }
    if (typeof raw === 'string') {
      return { input: raw };
    }
    if (Array.isArray(raw)) {
      return { input: raw };
    }
    if (typeof raw === 'object') {
      return raw;
    }
    return { input: raw };
  }

  private normalizeToolContent(raw: any): Array<Record<string, any>> {
    if (Array.isArray(raw)) {
      return raw;
    }
    if (raw && typeof raw === 'object' && Array.isArray(raw.content)) {
      return raw.content;
    }
    if (typeof raw === 'string') {
      return [{ type: 'text', text: raw }];
    }
    if (typeof raw === 'number' || typeof raw === 'boolean') {
      return [{ type: 'text', text: String(raw) }];
    }
    if (raw === null || typeof raw === 'undefined') {
      return [];
    }
    try {
      return [{ type: 'text', text: JSON.stringify(raw, null, 2) }];
    } catch {
      return [{ type: 'text', text: String(raw) }];
    }
  }

  private normalizeToolResultPayload(raw: any): any {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const clone = { ...raw };
      clone.content = this.normalizeToolContent(clone.content ?? clone.text ?? clone.output);
      clone._meta = {
        ...(clone._meta || {}),
        source: 'gemini',
      };
      return clone;
    }

    return {
      content: this.normalizeToolContent(raw),
      _meta: {
        source: 'gemini',
      },
    };
  }

  private emitToolStart(
    toolId: string,
    toolName: string,
    args: any,
    context: AdapterInvocationContext
  ): void {
    this.pendingTools.set(toolId, {
      toolName,
      arguments: args,
      startedAtIso: new Date().toISOString(),
    });

    context.safeWrite({
      type: 'tool_start',
      data: {
        id: toolId,
        toolName,
        arguments: args,
        timestamp: new Date().toISOString(),
        metadata: {
          provider: 'gemini',
          isExecuting: true,
        },
      },
    });
  }

  private emitToolResult(toolId: string, payload: any, context: AdapterInvocationContext): void {
    const pending = this.pendingTools.get(toolId);
    const toolName = pending?.toolName || this.extractToolName(payload);
    const args = pending?.arguments || this.normalizeToolArguments(payload?.input);
    const isError = Boolean(payload?.is_error || payload?.status === 'error');
    const resultPayload = this.normalizeToolResultPayload(
      payload?.output ?? payload?.result ?? payload?.content ?? payload
    );
    const timestampIso = new Date().toISOString();

    context.safeWrite({
      type: 'tool_result',
      data: {
        id: toolId,
        toolName,
        arguments: args,
        result: resultPayload,
        isError,
        timestamp: timestampIso,
        metadata: {
          provider: 'gemini',
          isExecuting: false,
        },
      },
    });

    if (isError) {
      context.safeWrite({
        type: 'tool_error',
        data: {
          id: toolId,
          toolName,
          arguments: args,
          result: resultPayload,
          isError: true,
          timestamp: timestampIso,
          metadata: {
            provider: 'gemini',
            isExecuting: false,
          },
        },
      });
    }

    this.pendingTools.delete(toolId);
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

    const ensureFlag = (flagNames: string[], value: string) => {
      const has = cliArgs.some(arg =>
        flagNames.some(flag => arg === flag || arg.startsWith(`${flag}=`))
      );
      if (!has) {
        cliArgs.push(`${flagNames[0]}=${value}`);
      }
    };

    ensureFlag(['--allowed-tools', '--allowedTools'], 'MCP,Read');
    if (prompt !== undefined) {
      const truncatedPrompt = this.truncatePrompt(prompt);
      const normalizedPrompt = this.normalizePrompt(truncatedPrompt);

      const hasPromptFlag = this.hasFlag(cliArgs, '-p', '--prompt');
      if (!hasPromptFlag) {
        cliArgs.push('-p', normalizedPrompt);
      }

      const hasOutputFormat = this.hasFlag(cliArgs, '-o', '--output-format');
      if (!hasOutputFormat) {
        cliArgs.push('--output-format', 'stream-json');
      }

      const hasApprovalMode = this.hasFlag(cliArgs, '--approval-mode', '--approval-mode');
      if (!hasApprovalMode) {
        cliArgs.push('--approval-mode', 'yolo');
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

    const removedCount = aglitProjectCount - (currentSessionPath.includes('.aglit-ai') ? 1 : 0);
    if (removedCount > 0) {
      console.log(`🧹 [GeminiAdapter] Cleaned up ${removedCount} old Aglit AI session projects`);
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

      const existingServers: Record<string, any> = settings.mcpServers ?? {};
      const previous = existingServers[serverName];
      const nextServers = {
        ...existingServers,
        [serverName]: serverConfig,
      };

      const prevSerialized = previous ? JSON.stringify(previous) : null;
      const nextSerialized = JSON.stringify(serverConfig);
      if (prevSerialized === nextSerialized) {
        return;
      }

      settings.mcpServers = nextServers;

      const serialized = JSON.stringify(settings, null, 2);
      ensureFileWithContent(settingsPath, serialized);
      console.log(`[GeminiAdapter] Registered MCP server ${serverName} in ${settingsPath}`);
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to ensure MCP server registration:`, error);
    }
  }

  writeConfigToHost(params: HostConfigParams): void {
    try {
      const configDir = this.resolveHostConfigDir(params.env?.GEMINI_CONFIG_DIR);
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
        `[GeminiAdapter] Updated Gemini config at ${configPath} for session ${params.sessionId}`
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
    const env: Record<string, string> = {
      GEMINI_SESSION_PATH: context.sessionPath,
      GEMINI_SESSION_ID: context.sessionId,
      GEMINI_CODE_DEBUG_LOGS_DIR: debugLogPath,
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

    const { sessionId, safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    const ensureState = () => {
      let state = this.streamSessions.get(sessionId);
      if (!state) {
        state = { messageId: null, text: '', logged: false };
        this.streamSessions.set(sessionId, state);
      }
      return state;
    };

    const finalizeState = (state: { text: string; logged: boolean }) => {
      const trimmed = state.text.trim();
      if (!trimmed) {
        state.logged = false;
        state.text = '';
        return;
      }

      logAssistantMessage(trimmed);
      appendAssistantOutput(trimmed.endsWith('\n') ? trimmed : `${trimmed}\n`);
      safeWrite({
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
    };

    if (event.type === 'message_start') {
      const state = ensureState();
      state.messageId = event.message?.id ?? null;
      state.text = '';
      state.logged = false;
      return { handled: true };
    }

    if (event.type === 'message_delta' && event.delta?.text) {
      const state = ensureState();
      state.text += event.delta.text;
      appendAssistantOutput(event.delta.text);
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      const state = ensureState();
      finalizeState(state);
      this.streamSessions.delete(sessionId);
      return { handled: true };
    }

    if (event.type === 'error' && event.error) {
      const state = ensureState();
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

      finalizeState(state);
      this.streamSessions.delete(sessionId);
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

    ensureArgPair('--input-format', 'stream-json');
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
    this.pendingTools.clear();
  }

  handleStdoutChunk(_payload: StdoutChunkPayload, _context: AdapterInvocationContext): void {
    // Gemini currently doesn't emit additional stdout information outside of JSON events.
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

    if (event.type === 'assistant' && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === 'tool_use') {
          const toolId = this.extractToolId(content);
          const toolName = this.extractToolName(content);
          const args = this.normalizeToolArguments(content.input ?? content.arguments);
          this.emitToolStart(toolId, toolName, args, context);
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
      for (const content of event.message.content) {
        if (content.type === 'tool_result') {
          const toolId = this.extractToolId(content);
          this.emitToolResult(toolId, content, context);
        }
      }
      return { handled: true };
    }

    if (event.type === 'result') {
      verboseLog('💰 [Gemini] Cost:', event.total_cost_usd, 'Usage:', event.usage);
      return { handled: true };
    }

    return null;
  }

  handleProcessExit(_context: AdapterInvocationContext): ProcessExitResult | void {
    // Nothing specific for Gemini; stream sessions already cleaned up via handleStreamEvent.
  }
}
