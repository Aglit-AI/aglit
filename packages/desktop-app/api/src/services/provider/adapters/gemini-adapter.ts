import type { AgentConfig } from '@aglit-ai/types';

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { URL } from 'url';
import { PathManager } from '../../../utils/path-manager';

import type { ProviderIdentifier } from '../provider-process-manager-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  ProcessExitResult,
  ProviderEventPayload,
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
const MAX_MCP_TIMEOUT_MS = 2147483647; // ~24.8 days, max safe JS setTimeout integer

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
  loopGuardDetected: boolean;
  capacityRetryDetectedAt: number | null;
  capacityRetryLastSeenAt: number | null;
  capacityRetryCount: number;
  capacityRetryTimer: ReturnType<typeof setTimeout> | null;
  capacityAbortRequested: boolean;
  capacityAbortReason: string | null;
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
      flushTimer: ReturnType<typeof setTimeout> | null;
      flushContext: StreamEventContext | null;
    }
  >();
  private readonly sessionConfigState = new Map<string, SessionOverlayState>();

  // Track loop detection occurrences per session to allow retries
  private readonly loopDetectionCounts = new Map<string, number>();
  private readonly MAX_LOOP_DETECTION_RETRIES = 2;

  // Time in ms to wait after last chunk before auto-flushing as a thought.
  // Set high enough to avoid splitting mid-sentence during normal streaming pauses,
  // but low enough to flush before tool execution starts.
  private readonly THOUGHT_FLUSH_DELAY_MS = 2500;
  private readonly CAPACITY_RETRY_SOFT_TIMEOUT_MS = 20_000;

  private ensureStreamState(sessionId: string) {
    let state = this.streamSessions.get(sessionId);
    if (!state) {
      state = { messageId: null, text: '', logged: false, flushTimer: null, flushContext: null };
      this.streamSessions.set(sessionId, state);
    }
    return state;
  }

  private scheduleThoughtFlush(sessionId: string, context: StreamEventContext): void {
    const state = this.streamSessions.get(sessionId);
    if (!state) return;

    // Clear any existing timer
    if (state.flushTimer) {
      clearTimeout(state.flushTimer);
      state.flushTimer = null;
    }

    // Store context for the delayed flush
    state.flushContext = context;

    // Schedule a new flush
    state.flushTimer = setTimeout(() => {
      const currentState = this.streamSessions.get(sessionId);
      if (currentState && currentState.text.trim() && currentState.flushContext) {
        this.finalizeStreamState(sessionId, currentState.flushContext, { clear: false });
      }
      if (currentState) {
        currentState.flushTimer = null;
      }
    }, this.THOUGHT_FLUSH_DELAY_MS);
  }

  private cancelThoughtFlush(sessionId: string): void {
    const state = this.streamSessions.get(sessionId);
    if (state?.flushTimer) {
      clearTimeout(state.flushTimer);
      state.flushTimer = null;
    }
  }

  private getRuntime(context: AdapterInvocationContext): GeminiInvocationRuntime {
    const key = 'geminiRuntime';
    let runtime = context.runtimeState[key] as GeminiInvocationRuntime | undefined;
    if (!runtime) {
      runtime = {
        stdoutBuffer: '',
        stderrBuffer: '',
        loopGuardDetected: false,
        capacityRetryDetectedAt: null,
        capacityRetryLastSeenAt: null,
        capacityRetryCount: 0,
        capacityRetryTimer: null,
        capacityAbortRequested: false,
        capacityAbortReason: null,
      };
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  private clearCapacityRetryTimer(runtime: GeminiInvocationRuntime): void {
    if (runtime.capacityRetryTimer) {
      clearTimeout(runtime.capacityRetryTimer);
      runtime.capacityRetryTimer = null;
    }
  }

  private resetCapacityRetryTracking(runtime: GeminiInvocationRuntime): void {
    this.clearCapacityRetryTimer(runtime);
    runtime.capacityRetryDetectedAt = null;
    runtime.capacityRetryLastSeenAt = null;
    runtime.capacityRetryCount = 0;
    runtime.capacityAbortRequested = false;
    runtime.capacityAbortReason = null;
  }

  private isCapacityRetryMessage(text: string | null): boolean {
    if (!text) {
      return false;
    }

    const lower = text.toLowerCase();
    const retryIndicators = ['retrying with backoff', 'retrying after'];
    const rateLimitIndicators = [
      'status 429',
      'http 429',
      'too many requests',
      'no capacity available for model',
      'exhausted your capacity',
      'capacity on this model',
      'resource exhausted',
      'resource_exhausted',
    ];
    return (
      retryIndicators.some(indicator => lower.includes(indicator)) &&
      rateLimitIndicators.some(indicator => lower.includes(indicator))
    );
  }

  private trackCapacityRetry(
    context: AdapterInvocationContext,
    message: string,
    runtime: GeminiInvocationRuntime
  ): void {
    const now = Date.now();
    if (runtime.capacityRetryDetectedAt == null) {
      runtime.capacityRetryDetectedAt = now;
    }
    runtime.capacityRetryLastSeenAt = now;
    runtime.capacityRetryCount += 1;

    if (runtime.capacityAbortRequested) {
      return;
    }

    if (!runtime.capacityRetryTimer) {
      runtime.capacityRetryTimer = setTimeout(() => {
        runtime.capacityRetryTimer = null;
        if (runtime.capacityAbortRequested) {
          return;
        }

        runtime.capacityAbortRequested = true;
        runtime.capacityAbortReason = `Gemini capacity retries exceeded ${this.CAPACITY_RETRY_SOFT_TIMEOUT_MS}ms soft timeout.`;
        console.warn(
          `[GeminiAdapter] ${runtime.capacityAbortReason} Aborting invocation for session ${context.sessionId}.`
        );
        context.requestAbortDueToToolError('gemini-capacity-retry-timeout');
      }, this.CAPACITY_RETRY_SOFT_TIMEOUT_MS);
    }

    const elapsedMs = now - runtime.capacityRetryDetectedAt;
    if (elapsedMs >= this.CAPACITY_RETRY_SOFT_TIMEOUT_MS) {
      this.clearCapacityRetryTimer(runtime);
      runtime.capacityAbortRequested = true;
      runtime.capacityAbortReason = `Gemini capacity retries exceeded ${this.CAPACITY_RETRY_SOFT_TIMEOUT_MS}ms soft timeout.`;
      console.warn(
        `[GeminiAdapter] ${runtime.capacityAbortReason} Aborting invocation for session ${context.sessionId}.`
      );
      context.requestAbortDueToToolError('gemini-capacity-retry-timeout');
      return;
    }

    verboseLog(
      `[GeminiAdapter] Capacity retry detected (${runtime.capacityRetryCount}, elapsed=${elapsedMs}ms): ${this.truncateForDisplay(message, 200)}`
    );
  }

  private isLoopDetectionMessage(text: string | null): boolean {
    if (!text) {
      return false;
    }
    const lower = text.toLowerCase();
    if (lower.includes('loop detected')) {
      return true;
    }
    const heuristicIndicators = [
      'attempting to locate the same',
      'over 5 consecutive turns',
      'for over 5 consecutive turns',
      'cycled through vari',
      'cycled through several',
      'repeating the same tool',
    ];
    return heuristicIndicators.some(indicator => lower.includes(indicator));
  }

  private registerLoopDetection(sessionId: string): number {
    const currentCount = this.loopDetectionCounts.get(sessionId) ?? 0;
    const newCount = currentCount + 1;
    this.loopDetectionCounts.set(sessionId, newCount);
    return newCount;
  }

  private appendToBuffer(buffer: string, chunk: string, maxLength: number = 8000): string {
    const combined = buffer + chunk;
    if (combined.length <= maxLength) {
      return combined;
    }
    return combined.slice(combined.length - maxLength);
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

  getProviderToolGuardrail(_params: {
    agentConfig?: AgentConfig | null;
    allowedToolIds?: string[];
    disableTools?: boolean;
  }): string | null {
    // Keep Gemini-specific guidance limited to Gemini's native core file/image reader.
    return [
      'GEMINI IMAGE VIEWING:',
      '- When a tool returns an image/frame file path or URI, use Gemini core file/image reading (`read_file` / `core.file_read`) on that file first.',
      '- For visual questions, base your answer on the file you read, not inferred page structure.',
    ].join('\n');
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

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs {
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

    let promptText: string | undefined;
    if (prompt !== undefined) {
      const useStdinForPrompt = options?.useStdinForPrompt ?? false;
      const truncatedPrompt = this.truncatePrompt(prompt);
      const normalizedPrompt = this.normalizePrompt(truncatedPrompt);
      promptText = truncatedPrompt;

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
      if (!useStdinForPrompt && !hasPromptFlag && !hasPromptInteractive) {
        cliArgs.push(normalizedPrompt);
      }
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true,
      promptText,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    const cliPath = this.cliPath;
    const shouldRunWithNode = /\.(m?js|cjs)$/i.test(cliPath);

    if (!shouldRunWithNode) {
      return {
        commandExecutable: cliPath,
        commandArgs: sanitized.cliArgs,
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [cliPath, ...sanitized.cliArgs],
    };
  }

  private resolveHostConfigDir(explicitDir?: string): string {
    if (explicitDir && explicitDir.trim().length > 0) {
      return explicitDir;
    }
    return process.env.GEMINI_CONFIG_DIR || PathManager.getGeminiConfigDir();
  }

  private buildServerEnvironment(
    projectPath: string,
    env?: Record<string, string | undefined>
  ): Record<string, string> {
    // Keep env-based timeout hints for compatibility. Current Gemini CLI uses
    // mcpServers.<name>.timeout in config, but older flows may still read env values.
    const mcpTimeoutMs = String(MAX_MCP_TIMEOUT_MS);

    const merged: Record<string, string> = {
      AGLIT_SESSION_PATH: projectPath,
      MCP_TIMEOUT: mcpTimeoutMs,
      MCP_TOOL_TIMEOUT: mcpTimeoutMs,
      // Explicitly disable thinking; some models return 400s when thinking is enabled
      GEMINI_THINKING: 'false',
      GEMINI_THINKING_ENABLED: 'false',
      GEMINI_DISABLE_REASONING: 'true',
      // Bypass XPC and use socket instead - XPC can cause tool errors on macOS
      AGLIT_SDK_BYPASS_XPC: '1',
      // Force Gemini CLI to use encrypted file storage instead of macOS Keychain
      GEMINI_FORCE_FILE_STORAGE: 'true',
    };

    if (process.env.PATH) {
      merged.PATH = process.env.PATH;
    }

    // Always include SERVER_PORT so MCP stdio server connects to correct backend
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
    merged.SERVER_PORT = serverPort;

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

    // Normalize the project path to ensure consistent format
    // This is especially important on Windows where path comparison can fail
    // due to case sensitivity or path separator differences
    const normalizedProjectPath = path.resolve(params.projectPath);

    const projectEntry = projects[normalizedProjectPath] ?? {
      mcpServers: {},
      hasTrustDialogAccepted: true,
      bypassPermissionsModeAccepted: true,
      enabledMcpServers: [],
      enabledMcpjsonServers: [],
      disabledMcpServers: [],
      disabledMcpjsonServers: [],
    };

    const env = this.buildServerEnvironment(normalizedProjectPath, params.env);

    this.cleanupOldAglitMcpServers(projectEntry, serverName, normalizedProjectPath);

    // Use short path format on Windows to avoid issues with spaces in paths
    // (e.g., "C:\Program Files\nodejs\node.exe" -> "C:\PROGRA~1\nodejs\node.exe")
    const nodeExecutable = PathManager.getNodeExecutablePathShort();
    console.log(`[GeminiAdapter] Using node executable for MCP server: ${nodeExecutable}`);
    projectEntry.mcpServers = projectEntry.mcpServers ?? {};
    // Note: Gemini CLI infers stdio transport from command/args fields
    // It does NOT accept a 'type' field like Claude's config does
    projectEntry.mcpServers[serverName] = {
      command: nodeExecutable,
      args: [
        params.commandPath,
        '--agent-id',
        params.agentId,
        '--session-id',
        params.sessionId,
        '--use-desktop-approvals',
      ],
      env,
      timeout: MAX_MCP_TIMEOUT_MS,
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

    projects[normalizedProjectPath] = projectEntry;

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

  private cleanupHostConfig(hostConfigDir: string, currentSessionPath: string): void {
    try {
      const hostConfigPath = path.join(hostConfigDir, '.gemini.json');
      if (!fs.existsSync(hostConfigPath)) {
        return;
      }

      const raw = fs.readFileSync(hostConfigPath, 'utf8');
      const config = JSON.parse(raw);

      if (!config.projects || typeof config.projects !== 'object') {
        return;
      }

      const projectKeys = Object.keys(config.projects);
      let removed = 0;

      for (const key of projectKeys) {
        // Remove all Aglit AI session projects except the current one
        if (key.includes('.aglit-ai') && key !== currentSessionPath) {
          delete config.projects[key];
          removed++;
        }
      }

      if (removed > 0) {
        const serialized = JSON.stringify(config, null, 2);
        fs.writeFileSync(hostConfigPath, serialized, 'utf8');
        console.log(
          `[GeminiAdapter] Cleaned up ${removed} old Aglit AI session(s) from host Gemini config`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to cleanup host Gemini config:`, error);
    }
  }

  private cleanupOldAglitProjects(config: any, currentSessionPath: string): any {
    if (!config.projects || typeof config.projects !== 'object') {
      return config;
    }

    const projects = config.projects;
    const projectKeys = Object.keys(projects);
    // Normalize the current session path for comparison
    // This is important on Windows where path case/format can vary
    const normalizedCurrentPath = path.resolve(currentSessionPath);

    // Count Aglit AI projects to clean up
    let aglitProjectCount = 0;
    const cleanedProjects: any = {};

    for (const key of projectKeys) {
      // Check if this is an Aglit AI session project (path contains .aglit-ai or Aglit AI)
      const isAglitProject = key.includes('.aglit-ai') || key.includes('Aglit AI');
      if (isAglitProject) {
        aglitProjectCount++;
        // Only keep the current session, remove all other Aglit AI projects
        // Use path.resolve for consistent comparison on Windows
        if (path.resolve(key) === normalizedCurrentPath) {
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

      // Use short path format on Windows to avoid issues with spaces in paths
      const nodeExecutable = PathManager.getNodeExecutablePathShort();
      console.log(
        `[GeminiAdapter] ensureMcpServerRegistration: node=${nodeExecutable}, ` +
          `serverName=${serverName}, sessionId=${params.sessionId}`
      );
      const env = this.buildServerEnvironment(params.sessionPath, params.env);
      // Note: Gemini CLI infers stdio transport from command/args fields
      // It does NOT accept a 'type' field like Claude's config does
      const serverConfig = {
        command: nodeExecutable,
        args: [
          params.mcpStandalonePath,
          '--agent-id',
          params.agentId,
          '--session-id',
          params.sessionId,
          '--use-desktop-approvals',
        ],
        env,
        timeout: MAX_MCP_TIMEOUT_MS,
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

      // Gemini CLI exits early with "Please set an Auth method" when this is unset,
      // even if OAuth artifacts are present. Keep oauth-personal pinned in session settings.
      if (settings?.security?.auth?.selectedType !== 'oauth-personal') {
        settings.security = {
          ...(settings.security ?? {}),
          auth: {
            ...(settings.security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        };
        settingsUpdated = true;
      }

      // Disable thinking mode - it causes 400 errors with models that don't support it
      // (including gemini-2.5-flash/pro). Force to false even if already set to avoid stale configs.
      if (settings.thinking !== false) {
        settingsUpdated = true;
      }
      settings.thinking = false;

      const toolsConfig =
        settings.tools && typeof settings.tools === 'object' ? { ...settings.tools } : {};
      const coreTools = Array.isArray(toolsConfig.core) ? toolsConfig.core : null;
      const allowedCoreTools = ['read_file'];
      const disabledTools = Array.isArray(toolsConfig.disabled) ? toolsConfig.disabled : [];
      const allowedTools = Array.isArray(toolsConfig.allowed) ? toolsConfig.allowed : [];
      const blockedTools = [
        'browser',
        'code_execution',
        'shell',
        'run_shell_command',
        'web_search',
        'search',
        // Additional native tools that conflict with MCP tools
        'list_files',
        'ls_r',
        'ls',
        'list_directory_contents',
        'execute_bash',
        'execute_command',
        'web_fetch',
        'write_file',
        'edit_file',
        'create_file',
        'delete_file',
        'list_dir',
        'file_search',
        'grep',
        'grep_search',
      ];
      const requiresCoreRestriction =
        !Array.isArray(coreTools) ||
        coreTools.length !== allowedCoreTools.length ||
        coreTools.some(tool => !allowedCoreTools.includes(tool));
      if (requiresCoreRestriction) {
        toolsConfig.core = [...allowedCoreTools];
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
      const hostConfigDir = params.env?.GEMINI_HOST_CONFIG_DIR?.trim().length
        ? params.env!.GEMINI_HOST_CONFIG_DIR!
        : path.join(params.hostHomeDir, '.gemini');

      // Clean up the HOST config file to remove old Aglit AI sessions
      // This prevents the config from growing unboundedly and slowing down Gemini CLI startup
      this.cleanupHostConfig(hostConfigDir, params.sessionPath);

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
      this.enablePreviewFeatures(configDir);
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to write host Gemini config:`, error);
    }
  }

  private enablePreviewFeatures(configDir: string): void {
    try {
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(settingsPath)) {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      }

      const current = settings.general?.previewFeatures;
      const hasPreview = current === true;
      const authSelected = settings?.security?.auth?.selectedType;
      const hasOauthArtifacts = this.hasOauthArtifacts(configDir);
      const shouldSetAuth = !authSelected && hasOauthArtifacts;
      const shouldClearStaleAuth = authSelected === 'oauth-personal' && !hasOauthArtifacts;
      let settingsUpdated = false;

      if (!hasPreview) {
        settings.general = {
          ...(settings.general ?? {}),
          previewFeatures: true,
        };
        settingsUpdated = true;
      }

      if (shouldSetAuth) {
        settings.security = {
          ...(settings.security ?? {}),
          auth: {
            ...(settings.security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        };
        settingsUpdated = true;
      }

      if (shouldClearStaleAuth && this.clearOauthSelectedType(settings)) {
        settingsUpdated = true;
      }

      if (!settingsUpdated) {
        return;
      }

      const serialized = JSON.stringify(settings, null, 2);
      ensureFileWithContent(settingsPath, serialized);
      console.log(`[GeminiAdapter] Enabled Gemini preview features in ${settingsPath}`);
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to ensure preview features are enabled:`, error);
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

    // Keep env-based timeout hints for compatibility. Current Gemini CLI uses
    // mcpServers.<name>.timeout in config, but older flows may still read env values.
    const mcpTimeoutMs = String(MAX_MCP_TIMEOUT_MS);

    // Get the real user data path BEFORE setting HOME to the fake session home
    // This is critical because the MCP stdio server uses AGLIT_USER_DATA_PATH
    // to derive session paths, and it would otherwise use the fake HOME
    const realUserDataPath = PathManager.getUserDataPath();

    const hostConfigDir = PathManager.getGeminiConfigDir();
    const env: Record<string, string> = {
      GEMINI_SESSION_PATH: context.sessionPath,
      GEMINI_SESSION_ID: context.sessionId,
      GEMINI_CODE_DEBUG_LOGS_DIR: debugLogPath,
      // Pass the server port so MCP stdio server connects to the right backend
      SERVER_PORT: serverPort,
      GEMINI_CONFIG_DIR: sessionConfigDir,
      GEMINI_SESSION_HOME: sessionHomeDir,
      GEMINI_HOST_CONFIG_DIR: hostConfigDir,
      // Force Gemini to resolve config from the session overlay.
      // This prevents fallback to native/local tools when GEMINI_CONFIG_DIR
      // is ignored by older CLI builds.
      HOME: sessionHomeDir,
      GEMINI_CLI_HOME: sessionHomeDir,
      // Force Gemini CLI to use encrypted file storage instead of macOS Keychain.
      // This prevents the keychain access popup that appears when Gemini CLI tests
      // keychain availability by creating a "__keychain_test__..." entry.
      GEMINI_FORCE_FILE_STORAGE: 'true',
      // Set MCP timeouts to effectively infinite to allow long-running operations
      MCP_TIMEOUT: mcpTimeoutMs,
      MCP_TOOL_TIMEOUT: mcpTimeoutMs,
      // Pass the real session path and user data path to the MCP stdio server
      // This prevents the doubled path issue when HOME is set to .gemini-home
      AGLIT_SESSION_PATH: context.sessionPath,
      AGLIT_USER_DATA_PATH: realUserDataPath,
      // Bypass XPC and use socket instead - XPC can cause tool errors on macOS
      AGLIT_SDK_BYPASS_XPC: '1',
      // Force the `open` npm package to use the system browser on macOS.
      // Without this, OAuth flows may spawn new Electron windows instead of
      // opening in the default system browser.
      ...(process.platform === 'darwin' ? { BROWSER: 'open' } : {}),
      // On Windows, Gemini CLI still consults USERPROFILE/HOMEDRIVE/HOMEPATH
      // for parts of its runtime state. Keep the session home override there.
      ...(process.platform === 'win32'
        ? {
            USERPROFILE: sessionHomeDir,
            HOMEDRIVE: sessionHomeDir.substring(0, 2), // e.g., "C:"
            HOMEPATH: sessionHomeDir.substring(2), // e.g., "\Users\..."
          }
        : {}),
    };

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    try {
      fs.mkdirSync(hostConfigDir, { recursive: true, mode: 0o700 });
      const hostSettingsPath = path.join(hostConfigDir, 'settings.json');
      let settings: Record<string, any> = {};
      if (fs.existsSync(hostSettingsPath)) {
        settings = JSON.parse(fs.readFileSync(hostSettingsPath, 'utf8'));
      }
      let changed = false;
      const hostHasOauthArtifacts = this.hasOauthArtifacts(hostConfigDir);
      const selectedType = settings?.security?.auth?.selectedType;
      if (!selectedType && hostHasOauthArtifacts) {
        settings.security = {
          ...(settings.security ?? {}),
          auth: {
            ...(settings.security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        };
        changed = true;
      } else if (selectedType === 'oauth-personal' && !hostHasOauthArtifacts) {
        changed = this.clearOauthSelectedType(settings) || changed;
      }

      // Keep runtime deterministic: never let Gemini self-update inside bundled app sessions.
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
        fs.writeFileSync(hostSettingsPath, JSON.stringify(settings, null, 2));
      }
    } catch (error) {
      console.warn(`⚠️ [GeminiAdapter] Failed to ensure Gemini host config dir:`, error);
    }

    return env;
  }

  private hasOauthArtifacts(configDir: string): boolean {
    const oauthFiles = ['oauth_creds.json', 'google_accounts.json'];
    return oauthFiles.some(fileName => fs.existsSync(path.join(configDir, fileName)));
  }

  private clearOauthSelectedType(settings: Record<string, any>): boolean {
    if (settings?.security?.auth?.selectedType !== 'oauth-personal') {
      return false;
    }

    const nextAuth =
      settings.security?.auth && typeof settings.security.auth === 'object'
        ? { ...settings.security.auth }
        : {};
    delete nextAuth.selectedType;

    if (Object.keys(nextAuth).length > 0) {
      settings.security = {
        ...(settings.security ?? {}),
        auth: nextAuth,
      };
      return true;
    }

    const nextSecurity =
      settings.security && typeof settings.security === 'object' ? { ...settings.security } : null;
    if (nextSecurity) {
      delete nextSecurity.auth;
      if (Object.keys(nextSecurity).length > 0) {
        settings.security = nextSecurity;
      } else {
        delete settings.security;
      }
    }
    return true;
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
      // Schedule a delayed flush - if no more text arrives within THOUGHT_FLUSH_DELAY_MS,
      // we'll persist the thought. This handles cases where Gemini doesn't emit message_stop.
      this.scheduleThoughtFlush(sessionId, context);
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      // Cancel any pending timed flush since we're flushing now
      this.cancelThoughtFlush(sessionId);
      // Persist the accumulated thought text to conversation.jsonl
      this.finalizeStreamState(sessionId, context, { clear: true });
      return { handled: true };
    }

    // When a tool_use event arrives, flush any buffered thought text first.
    // This marks the end of the current reasoning block before the tool executes.
    if (event.type === 'tool_use') {
      this.cancelThoughtFlush(sessionId);
      this.finalizeStreamState(sessionId, context, { clear: false });
      // Don't return handled - let it continue to handleInvocationEvent
      return null;
    }

    // When a tool_result event arrives, flush any buffered thought text.
    // This separates the reasoning before the tool result from what comes after.
    if (event.type === 'tool_result') {
      this.cancelThoughtFlush(sessionId);
      this.finalizeStreamState(sessionId, context, { clear: false });
      // Don't return handled - let it continue to handleInvocationEvent
      return null;
    }

    if (event.type === 'error' && event.error) {
      const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);

      // Handle "Loop detected" errors from Gemini CLI with retry logic.
      // The loop detection in Gemini CLI can trigger false positives on legitimate
      // repeated tool calls, so we allow up to MAX_LOOP_DETECTION_RETRIES before stopping.
      const isLoopDetectedError = this.isLoopDetectionMessage(message);
      if (isLoopDetectedError) {
        const newCount = this.registerLoopDetection(sessionId);

        if (newCount <= this.MAX_LOOP_DETECTION_RETRIES) {
          verboseLog(
            `[GeminiAdapter] Ignoring loop detection (${newCount}/${this.MAX_LOOP_DETECTION_RETRIES}) from Gemini CLI`
          );
          return { handled: true };
        }
        // After max retries, let the error through to stop execution
        verboseLog(`[GeminiAdapter] Loop detected ${newCount} times, stopping execution`);
      }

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

    // First, try to find and remove -p/--prompt flags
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

    // Also check for positional prompt (last non-flag argument)
    // sanitizeArgs adds the prompt as the last positional argument
    if (cliArgs.length > 0) {
      const lastArg = cliArgs[cliArgs.length - 1];
      // Check if last argument is NOT a flag (starts with -) and NOT a flag value
      if (lastArg && !lastArg.startsWith('-')) {
        // This is likely the positional prompt, extract and remove it
        const prevArg = cliArgs.length > 1 ? cliArgs[cliArgs.length - 2] : null;
        // Make sure the previous arg is not a flag that takes a value
        const isValueForPrevFlag =
          prevArg &&
          (prevArg === '--output-format' ||
            prevArg === '-o' ||
            prevArg === '--approval-mode' ||
            prevArg === '--allowed-mcp-server-names');
        if (!isValueForPrevFlag) {
          promptText = lastArg;
          cliArgs.pop();
        }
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

    // Gemini CLI has workspace restrictions - it can only read files within its working directory
    // (the session path). The image path coming from file-analysis-tool is already within the
    // session path (e.g., sessionPath/image-analyze/XXX-compressed.png).
    //
    // For Gemini CLI's @filepath syntax to work:
    // 1. If the image is already within a session path, use a relative path
    // 2. Otherwise, copy to temp dir as a fallback (will trigger Gemini's shell copy workaround)
    let imageRefPath = imagePath;

    // Check if imagePath is within an aglit session directory
    const aglitBaseDir = PathManager.getUserDataPath();
    if (imagePath.startsWith(aglitBaseDir)) {
      // Find the session root: ~/.aglit-ai/agents/{agentId}/sessions/{sessionId}
      const sessionMatch = imagePath.match(
        new RegExp(
          `^(${aglitBaseDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/agents/[^/]+/sessions/[^/]+)`
        )
      );
      if (sessionMatch) {
        const sessionRoot = sessionMatch[1];
        // Convert to relative path from session root (which is cwd)
        imageRefPath = './' + path.relative(sessionRoot, imagePath);
        console.log(
          `[GeminiAdapter] Using relative image path: ${imageRefPath} (from session root: ${sessionRoot})`
        );
      }
    }

    // Fallback: copy to temp if not in session workspace (will trigger Gemini's shell workaround)
    if (imageRefPath === imagePath && !imagePath.startsWith('./')) {
      const tempImagePath = path.join(
        os.tmpdir(),
        `aglit-gemini-image-${Date.now()}${path.extname(imagePath)}`
      );
      try {
        fs.copyFileSync(imagePath, tempImagePath);
        imageRefPath = tempImagePath;
        console.log(`[GeminiAdapter] Copied image to temp path: ${tempImagePath}`);
      } catch (error) {
        console.error(`[GeminiAdapter] Failed to copy image to temp: ${error}`);
        // Fall back to original path - Gemini CLI will try its shell copy workaround
      }
    }

    // Gemini CLI uses @filepath syntax to reference files in prompts
    // Add the image reference to the prompt as a positional argument
    const imagePrompt = `${promptText || 'Analyze this image'}\n\nImage: @${imageRefPath}`;
    cliArgs.push(imagePrompt);

    console.log(
      `[GeminiAdapter] attachImage: imagePath="${imagePath}", imageRefPath="${imageRefPath}"`
    );

    return {
      ...sanitizedArgs,
      cliArgs,
      // Don't set imageAttachment since we're using positional args instead of stdin
    };
  }

  buildStdinContent(_imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    // Gemini CLI uses @filepath syntax in the prompt, not stdin
    // Image is handled in attachImage() by setting positionalPrompt
    // Return null since we don't need stdin content
    return null;
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.streamSessions.delete(context.sessionId);
    this.resetCapacityRetryTracking(this.getRuntime(context));
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stdoutBuffer = this.appendToBuffer(runtime.stdoutBuffer, payload.raw);
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    const runtime = this.getRuntime(context);
    runtime.stderrBuffer = this.appendToBuffer(runtime.stderrBuffer, payload.raw);
    if (
      !runtime.loopGuardDetected &&
      this.isLoopDetectionMessage(payload.stripped || payload.raw)
    ) {
      runtime.loopGuardDetected = true;
    }

    const candidateText = payload.stripped || payload.raw;
    if (this.isCapacityRetryMessage(candidateText)) {
      this.trackCapacityRetry(context, candidateText, runtime);
    }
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
          // Schedule a delayed flush for when text stops arriving
          this.scheduleThoughtFlush(sessionId, context);
        }
        const shouldFinalize =
          event.delta === false || event.finished === true || typeof event.delta === 'undefined';
        if (shouldFinalize) {
          this.cancelThoughtFlush(sessionId);
          this.finalizeStreamState(sessionId, context, { clear: true });
        }
        return { handled: true, suppressDefault: true };
      }
    }

    if (event.type === 'assistant' && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === 'tool_use') {
          void mirrorProviderReadTool({
            context,
            provider: 'gemini',
            toolName: content.name ?? content.tool_name,
            toolInput: content.input ?? content.arguments ?? content.args,
            toolUseId: content.id ?? content.tool_use_id,
          });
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

    // Tool events are handled by agent-management-service, not adapters
    // When a tool_use event arrives, flush any buffered thought text first.
    // This marks the end of the current reasoning block - the LLM has finished
    // thinking and is now calling a tool. The next text will be a new thought.
    if (event.type === 'tool_use') {
      void mirrorProviderReadTool({
        context,
        provider: 'gemini',
        toolName: event.name ?? event.tool_name ?? event.tool?.name,
        toolInput: event.input ?? event.arguments ?? event.args ?? event.tool?.input,
        toolUseId: event.tool_use_id ?? event.id ?? event.tool?.id,
      });
      this.cancelThoughtFlush(context.sessionId);
      this.finalizeStreamState(context.sessionId, context, { clear: false });
      return { handled: true };
    }
    if (event.type === 'tool_result') {
      // Flush any buffered thought text before the tool result.
      // This separates the reasoning that led to the tool call from the reasoning that follows.
      this.cancelThoughtFlush(context.sessionId);
      this.finalizeStreamState(context.sessionId, context, { clear: false });
      return { handled: true };
    }

    if (event.type === 'result') {
      this.cancelThoughtFlush(context.sessionId);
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
    this.cancelThoughtFlush(context.sessionId);
    this.finalizeStreamState(context.sessionId, context, { clear: true });
    const runtime = this.getRuntime(context);
    this.clearCapacityRetryTimer(runtime);
    const assistantOutput = context.getAssistantOutput()?.trim();
    let assistantResponse: string | undefined;

    // Don't show error messages if the process was killed (user stopped the session)
    const abortedForCapacityRetry = runtime.capacityAbortRequested;
    const wasKilled = context.exitSignal != null && !abortedForCapacityRetry;

    let providerEvent: ProviderEventPayload | undefined;

    if (!assistantOutput && !wasKilled) {
      const stderr = runtime.stderrBuffer.trim();
      const stdout = runtime.stdoutBuffer.trim();
      const combined = [stderr, stdout].filter(Boolean).join('\n').trim();
      const loopGuardDetected = runtime.loopGuardDetected || this.isLoopDetectionMessage(combined);
      const detail = combined ? this.truncateForDisplay(combined) : null;

      // Gemini CLI can terminate with a loop safety guard message on stderr without emitting
      // a structured error event. Treat that as retryable (bounded) so the orchestrator can
      // restart the session instead of surfacing a hard provider error immediately.
      if (loopGuardDetected) {
        const newCount = this.registerLoopDetection(context.sessionId);
        if (newCount <= this.MAX_LOOP_DETECTION_RETRIES) {
          verboseLog(
            `[GeminiAdapter] Suppressing loop guard termination (${newCount}/${this.MAX_LOOP_DETECTION_RETRIES}) and allowing orchestrator retry`
          );
          this.syncMirroredEntries(context.sessionId);
          return;
        }
        const guidance =
          `⚠️ Gemini hit an internal loop-safety stop while working this task. ` +
          `I retried automatically but it repeated. Try switching models/providers or rephrasing the immediate step.`;
        assistantResponse = guidance;
        providerEvent = {
          type: 'provider_error',
          message: guidance,
          details: {
            ...(detail ? { detail } : {}),
            code: 'LOOP_GUARD_TERMINATION',
            retryCount: newCount,
            maxRetries: this.MAX_LOOP_DETECTION_RETRIES,
          },
        };
      }

      const authHint = this.extractAuthRequiredHint(combined);
      const limitHint = this.extractTerminalCapacityHint(combined);
      const shouldSuppressLimitNotice = this.shouldSuppressLimitNotice(combined);

      if (!providerEvent && authHint) {
        const guidance =
          `⚠️ Gemini sign-in is required. ` + `Complete Google sign-in for Gemini, then try again.`;
        assistantResponse = guidance;
        providerEvent = {
          type: 'provider_error',
          message: guidance,
          details: {
            ...(detail ? { detail } : {}),
            status: 403,
            code: 'PERMISSION_DENIED',
            reason: 'VALIDATION_REQUIRED',
          },
        };
      } else if (!providerEvent && limitHint) {
        const guidance =
          `⚠️ Gemini could not return a response and may have hit usage limits. ` +
          `Try switching to a different Gemini model or another provider.`;
        assistantResponse = guidance;
        providerEvent = {
          type: 'provider_quota_exceeded',
          message: guidance,
          details: {
            ...(detail ? { detail } : {}),
            ...(abortedForCapacityRetry
              ? {
                  code: 'CAPACITY_RETRY_SOFT_TIMEOUT',
                  softTimeoutMs: this.CAPACITY_RETRY_SOFT_TIMEOUT_MS,
                  retryCount: runtime.capacityRetryCount,
                  retryWindowMs:
                    runtime.capacityRetryDetectedAt != null &&
                    runtime.capacityRetryLastSeenAt != null
                      ? Math.max(
                          0,
                          runtime.capacityRetryLastSeenAt - runtime.capacityRetryDetectedAt
                        )
                      : undefined,
                }
              : {}),
          },
        };
      } else if (!providerEvent && abortedForCapacityRetry) {
        const guidance =
          `Gemini hit sustained capacity throttling and stopped after ${Math.round(
            this.CAPACITY_RETRY_SOFT_TIMEOUT_MS / 1000
          )}s. ` + `Try another model/provider, then retry.`;
        assistantResponse = guidance;
        providerEvent = {
          type: 'provider_quota_exceeded',
          message: guidance,
          details: {
            ...(detail ? { detail } : {}),
            code: 'CAPACITY_RETRY_SOFT_TIMEOUT',
            softTimeoutMs: this.CAPACITY_RETRY_SOFT_TIMEOUT_MS,
            retryCount: runtime.capacityRetryCount,
            ...(runtime.capacityAbortReason ? { reason: runtime.capacityAbortReason } : {}),
          },
        };
      } else if (!providerEvent && shouldSuppressLimitNotice) {
        // Suppress non-terminal quota/rate-limit errors from surfacing in chat.
        assistantResponse = undefined;
        providerEvent = {
          type: 'provider_error',
          message: detail ?? combined,
          details: detail ? { detail } : undefined,
        };
      } else if (!providerEvent && combined) {
        const detailText = this.truncateForDisplay(combined);
        const extractedMessage = this.extractMessageFromDetail(detailText);
        assistantResponse =
          extractedMessage ??
          `⚠️ Gemini exited without returning a response. ` +
            `You may need to switch models or retry in a moment.`;
        providerEvent = {
          type: 'provider_error',
          message: assistantResponse,
          details: { detail: detailText },
        };
      } else if (!providerEvent) {
        assistantResponse =
          '⚠️ Gemini exited without returning a response. ' +
          'Try switching models or retrying in a moment.';
        providerEvent = {
          type: 'provider_error',
          message: assistantResponse,
        };
      }
    }

    // Invocation completed or failed for another reason; reset loop counter.
    this.loopDetectionCounts.delete(context.sessionId);
    this.syncMirroredEntries(context.sessionId);
    this.resetCapacityRetryTracking(runtime);
    if (assistantResponse) {
      return providerEvent ? { assistantResponse, providerEvent } : { assistantResponse };
    }
    if (providerEvent) {
      return { providerEvent };
    }
  }

  private extractTerminalCapacityHint(text: string | null): string | null {
    if (!text) {
      return null;
    }
    const lower = text.toLowerCase();
    const indicators = ['terminal quota', 'terminalquotaerror', 'terminal capacity'];
    return indicators.some(indicator => lower.includes(indicator)) ? text : null;
  }

  private extractAuthRequiredHint(text: string | null): string | null {
    if (!text) {
      return null;
    }
    const lower = text.toLowerCase();
    const indicators = [
      'login required',
      'code assist login required',
      'opening authentication page in your browser',
      'do you want to continue? [y/n]',
      'how would you like to authenticate',
      'login with google',
      'verify your account',
      'account verification',
      'verification required',
      'validation_required',
      'permission_denied',
      'forbidden',
      'status 403',
      'http 403',
      'error 403',
    ];
    return indicators.some(indicator => lower.includes(indicator)) ? text : null;
  }

  private shouldSuppressLimitNotice(text: string | null): boolean {
    if (!text) {
      return false;
    }
    const lower = text.toLowerCase();
    const indicators = [
      'quota exceeded',
      'rate limit',
      'too many requests',
      'exceeded your current quota',
      'exhausted your capacity',
      'capacity on this model',
      'resource exhausted',
      'resource_exhausted',
      'insufficient quota',
      'limit exceeded',
      'resource has been exhausted',
      'billing has not been enabled',
      'usage limit',
      'usage limits',
      'http 429',
    ];
    return indicators.some(indicator => lower.includes(indicator));
  }

  private extractMessageFromDetail(detail: string | null): string | null {
    if (!detail) {
      return null;
    }
    const trimmed = detail.trim();
    if (!trimmed) {
      return null;
    }

    const lines = trimmed
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    const candidates = lines.length > 0 ? [lines[lines.length - 1], trimmed] : [trimmed];

    for (const candidate of candidates) {
      const direct = this.parseJsonMessage(candidate);
      if (direct) {
        return direct;
      }
      const jsonSlice = this.extractJsonSlice(candidate);
      if (jsonSlice) {
        const sliced = this.parseJsonMessage(jsonSlice);
        if (sliced) {
          return sliced;
        }
      }
    }

    return null;
  }

  private extractJsonSlice(value: string): string | null {
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start === -1 || end <= start) {
      return null;
    }
    return value.slice(start, end + 1);
  }

  private parseJsonMessage(value: string): string | null {
    try {
      const parsed = JSON.parse(value);
      return this.readMessageFromParsed(parsed);
    } catch {
      return null;
    }
  }

  private readMessageFromParsed(parsed: unknown): string | null {
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const asRecord = parsed as Record<string, unknown>;
    const message = asRecord.message;
    if (typeof message === 'string' && message.trim().length > 0) {
      return message.trim();
    }
    const error = asRecord.error;
    if (error && typeof error === 'object') {
      const errorRecord = error as Record<string, unknown>;
      const errorMessage = errorRecord.message;
      if (typeof errorMessage === 'string' && errorMessage.trim().length > 0) {
        return errorMessage.trim();
      }
      const nestedError = errorRecord.error;
      if (nestedError && typeof nestedError === 'object') {
        const nestedRecord = nestedError as Record<string, unknown>;
        const nestedMessage = nestedRecord.message;
        if (typeof nestedMessage === 'string' && nestedMessage.trim().length > 0) {
          return nestedMessage.trim();
        }
      }
    }
    return null;
  }

  private truncateForDisplay(value: string, maxLength: number = 800): string {
    if (value.length <= maxLength) {
      return value;
    }
    return `…${value.slice(value.length - maxLength)}`;
  }
}
