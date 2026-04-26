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
  SanitizeArgsOptions,
  SanitizedArgs,
  StderrChunkPayload,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';
import {
  findClaudeCredentialsInKeychain,
  listClaudeCredentialHashedServiceNames,
} from '../../../utils/claude-keychain';
import { resolveProviderPlanInfo } from '../provider-plan-status';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

type ClaudeEffort = 'low' | 'medium' | 'high';

const normalizeClaudeEffort = (raw?: string | null): ClaudeEffort => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'low' || value === 'medium' || value === 'high') {
    return value;
  }
  return 'low';
};

// Performance timing helper
const TIMING_ENABLED = process.env.AGLIT_CLAUDE_TIMING === '1' || true; // Always enabled for now
function timeStart(label: string): () => void {
  if (!TIMING_ENABLED) return () => {};
  const start = performance.now();
  return () => {
    const elapsed = performance.now() - start;
    console.log(`⏱️ [ClaudeAdapter:TIMING] ${label}: ${elapsed.toFixed(2)}ms`);
  };
}

// Global caches that persist across HMR reloads
// Using globalThis to survive module reloads during development
interface ClaudeAdapterGlobalCache {
  cliPath: string | null;
  keychain: { json: string; fetchedAt: number } | null;
  initialized: boolean;
  forceCredentialResync: boolean;
}
interface ClaudeCredentialMetadata {
  hasToken: boolean;
  expiresAtMs: number | null;
  isExpired: boolean | null;
}
const GLOBAL_CACHE_KEY = '__claudeAdapterCache__';
function getGlobalCache(): ClaudeAdapterGlobalCache {
  if (!(globalThis as any)[GLOBAL_CACHE_KEY]) {
    (globalThis as any)[GLOBAL_CACHE_KEY] = {
      cliPath: null,
      keychain: null,
      initialized: false,
      forceCredentialResync: false,
    };
  }
  return (globalThis as any)[GLOBAL_CACHE_KEY];
}

/**
 * Pre-warm the Claude adapter caches during app startup.
 * This avoids ~500ms+ latency on the first chat request.
 * Should be called early in the app initialization.
 */
export async function initializeClaudeAdapterCache(): Promise<void> {
  const cache = getGlobalCache();
  if (cache.initialized) {
    console.log(`⏱️ [ClaudeAdapter] Cache already initialized, skipping`);
    return;
  }

  const startTime = performance.now();
  console.log(`⏱️ [ClaudeAdapter] Pre-warming caches at startup...`);

  // Pre-fetch CLI path (async to not block startup)
  try {
    if (!cache.cliPath) {
      cache.cliPath = PathManager.getClaudeCliPath();
      console.log(`⏱️ [ClaudeAdapter] CLI path cached: ${cache.cliPath}`);
    }
  } catch (error) {
    console.warn(`⚠️ [ClaudeAdapter] Failed to pre-cache CLI path:`, error);
  }

  // Pre-fetch keychain credentials
  try {
    if (!cache.keychain) {
      const username = os.userInfo().username;
      const keychainMatch = findClaudeCredentialsInKeychain({
        username,
        configDir: PathManager.getClaudeConfigDir(),
      });
      if (keychainMatch?.credentialsJson) {
        cache.keychain = { json: keychainMatch.credentialsJson, fetchedAt: Date.now() };
        console.log(`⏱️ [ClaudeAdapter] Keychain credentials cached`);
      }
    }
  } catch (error) {
    // Expected to fail if user hasn't logged in yet
    verboseLog(`[ClaudeAdapter] Keychain pre-fetch failed (may not be logged in):`, error);
  }

  cache.initialized = true;
  const elapsed = performance.now() - startTime;
  console.log(`⏱️ [ClaudeAdapter] Cache pre-warming complete: ${elapsed.toFixed(0)}ms`);
}

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'claude';
  readonly displayName = 'Claude';

  isPaidPlan(): boolean {
    return this.getPlanInfo().isPaidPlan;
  }

  getPlanInfo() {
    return resolveProviderPlanInfo('claude');
  }
  private readonly streamSessions = new Map<
    string,
    {
      messageId: string | null;
      text: string;
      logged: boolean;
    }
  >();
  private readonly authErrorHints = new Map<
    string,
    { status: 401 | 403; detail: string; capturedAt: string }
  >();

  // TTL for keychain cache
  private static readonly KEYCHAIN_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
  private static readonly CREDENTIAL_EXPIRY_SKEW_MS = 30 * 1000; // 30 seconds

  /**
   * Lazy-load the CLI path with global caching that survives HMR
   */
  private get cliPath(): string {
    const cache = getGlobalCache();
    if (!cache.cliPath) {
      console.log(
        `⏱️ [ClaudeAdapter] CLI path cache MISS - resolving PathManager.getClaudeCliPath()`
      );
      cache.cliPath = PathManager.getClaudeCliPath();
    } else {
      console.log(`⏱️ [ClaudeAdapter] CLI path cache HIT`);
    }
    return cache.cliPath;
  }

  /**
   * Get keychain credentials with global caching that survives HMR.
   * Returns cached value if within TTL, otherwise fetches fresh from Keychain.
   */
  private getKeychainCredentials(options?: {
    forceRefresh?: boolean;
    configDir?: string;
  }): string | null {
    const now = Date.now();
    const cache = getGlobalCache();
    const forceRefresh = options?.forceRefresh === true;
    const configDir = options?.configDir ?? PathManager.getClaudeConfigDir();

    // Return cached if valid
    if (
      !forceRefresh &&
      cache.keychain &&
      now - cache.keychain.fetchedAt < ClaudeAdapter.KEYCHAIN_CACHE_TTL_MS
    ) {
      console.log(
        `⏱️ [ClaudeAdapter] Keychain cache HIT (age: ${now - cache.keychain.fetchedAt}ms)`
      );
      return cache.keychain.json;
    }
    console.log(
      `⏱️ [ClaudeAdapter] Keychain cache ${forceRefresh ? 'BYPASS' : 'MISS'} - fetching from Keychain`
    );

    // Fetch from Keychain
    try {
      const username = os.userInfo().username;
      const keychainMatch = findClaudeCredentialsInKeychain({
        username,
        configDir,
      });
      if (keychainMatch?.credentialsJson) {
        cache.keychain = { json: keychainMatch.credentialsJson, fetchedAt: now };
        return keychainMatch.credentialsJson;
      }
    } catch (error) {
      verboseLog('[ClaudeAdapter] Keychain fetch failed:', error);
    }

    return null;
  }

  private invalidateKeychainCache(reason: string): void {
    const cache = getGlobalCache();
    cache.keychain = null;
    verboseLog(`[ClaudeAdapter] Invalidated keychain cache (${reason})`);
  }

  private markCredentialResyncNeeded(reason: string): void {
    const cache = getGlobalCache();
    cache.forceCredentialResync = true;
    verboseLog(`[ClaudeAdapter] Marked credential resync as needed (${reason})`);
  }

  private consumeCredentialResyncFlag(): boolean {
    const cache = getGlobalCache();
    const shouldResync = cache.forceCredentialResync === true;
    if (shouldResync) {
      cache.forceCredentialResync = false;
    }
    return shouldResync;
  }

  private hasCredentialToken(payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') {
      return false;
    }
    const candidate = payload as Record<string, unknown>;
    const tokenFields = [
      candidate.accessToken,
      candidate.access_token,
      candidate.refreshToken,
      candidate.refresh_token,
      candidate.id_token,
      candidate.idToken,
      candidate.token,
    ];
    return tokenFields.some(value => typeof value === 'string' && value.trim().length > 0);
  }

  private normalizeCredentialExpiry(raw: unknown): number | null {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw >= 1_000_000_000_000 ? raw : raw * 1000;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) {
        return null;
      }
      if (/^\d+$/.test(trimmed)) {
        return this.normalizeCredentialExpiry(Number(trimmed));
      }
      const parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) {
        return parsedDate;
      }
    }
    return null;
  }

  private getCredentialMetadata(content: string): ClaudeCredentialMetadata {
    try {
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object') {
        return { hasToken: false, expiresAtMs: null, isExpired: null };
      }

      const parsedObj = parsed as Record<string, unknown>;
      const candidatePayloads: Array<Record<string, unknown>> = [];
      for (const candidate of [
        parsedObj.claudeAiOauth,
        parsedObj.oauth,
        parsedObj.auth,
        parsedObj,
      ]) {
        if (candidate && typeof candidate === 'object') {
          candidatePayloads.push(candidate as Record<string, unknown>);
        }
      }

      let credentialPayload: Record<string, unknown> | null = null;
      for (const candidate of candidatePayloads) {
        if (this.hasCredentialToken(candidate)) {
          credentialPayload = candidate;
          break;
        }
      }

      if (!credentialPayload) {
        return { hasToken: false, expiresAtMs: null, isExpired: null };
      }

      const rawExpiry =
        credentialPayload.expiresAt ??
        credentialPayload.expires_at ??
        parsedObj.expiresAt ??
        parsedObj.expires_at;
      const expiresAtMs = this.normalizeCredentialExpiry(rawExpiry);
      const isExpired =
        expiresAtMs === null
          ? null
          : expiresAtMs <= Date.now() + ClaudeAdapter.CREDENTIAL_EXPIRY_SKEW_MS;

      return {
        hasToken: true,
        expiresAtMs,
        isExpired,
      };
    } catch {
      return { hasToken: false, expiresAtMs: null, isExpired: null };
    }
  }

  // Claude context window limits (conservative character estimates)
  // Claude Sonnet 4: 200K tokens ≈ ~600K chars (3 chars/token average)
  // Claude Opus 4: 200K tokens ≈ ~600K chars
  // Using 500K chars as a safe limit with buffer for system prompts and overhead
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
      `[ClaudeAdapter] Prompt too long (${prompt.length} chars), applying smart truncation to ${maxChars} chars`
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
      `[ClaudeAdapter] Smart truncation complete: ${prompt.length} → ${result.length} chars`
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
      `[ClaudeAdapter] Conversation has ${messages.length} messages (${messages.filter(m => m.role === 'user').length} user, ${messages.filter(m => m.role === 'assistant').length} assistant)`
    );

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

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs {
    const endTotalTiming = timeStart('sanitizeArgs (total)');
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
        '[ClaudeAdapter] Stripping session arguments from Claude provider args:',
        strippedArgs
      );
    }

    const cliArgs = [...sanitizedProviderArgs];
    const hasEffortOverride = cliArgs.some(
      arg => arg === '--effort' || arg.startsWith('--effort=')
    );
    if (!hasEffortOverride) {
      const defaultEffort = normalizeClaudeEffort(process.env.AGLIT_CLAUDE_EFFORT);
      cliArgs.push('--effort', defaultEffort);
    }

    const ensureFlag = (flagNames: string[], value: string) => {
      const has = cliArgs.some(arg =>
        flagNames.some(flag => arg === flag || arg.startsWith(`${flag}=`))
      );
      if (!has) {
        const flag = flagNames[0];
        cliArgs.push(`${flag}=${value}`);
      }
    };

    // Limit Claude to MCP + Read unless explicitly overridden.
    ensureFlag(['--allowed-tools', '--allowedTools'], 'MCP,Read');
    ensureFlag(
      ['--disallowed-tools', '--disallowedTools'],
      ['Bash', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite'].join(
        ','
      )
    );
    let promptText: string | undefined;
    if (prompt !== undefined) {
      const useStdinForPrompt = options?.useStdinForPrompt ?? false;
      // Truncate prompt if too long to prevent "Prompt is too long" errors
      const endTruncateTiming = timeStart('truncatePrompt');
      const truncatedPrompt = this.truncatePrompt(prompt);
      endTruncateTiming();
      console.log(`⏱️ [ClaudeAdapter:TIMING] prompt length: ${prompt.length} chars`);
      promptText = truncatedPrompt;

      // Replace literal newlines with \n escape sequences for cleaner CLI argument passing
      const endEscapeTiming = timeStart('escapePrompt (newline replacement)');
      const escapedPrompt = truncatedPrompt.replace(/\n/g, '\\n');
      const normalizedPrompt = escapedPrompt.endsWith('\\n')
        ? escapedPrompt
        : `${escapedPrompt}\\n`;
      endEscapeTiming();

      if (!cliArgs.includes('--print')) {
        cliArgs.push('--print');
      }

      if (!cliArgs.some(arg => arg.startsWith('--output-format'))) {
        cliArgs.push('--output-format', 'stream-json');
      }

      if (!cliArgs.includes('--include-partial-messages')) {
        cliArgs.push('--include-partial-messages');
      }

      if (!cliArgs.includes('--verbose')) {
        cliArgs.push('--verbose');
      }

      if (
        !cliArgs.some(arg => arg === '--permission-mode' || arg.startsWith('--permission-mode='))
      ) {
        cliArgs.push('--permission-mode', 'bypassPermissions');
      }

      if (!useStdinForPrompt) {
        cliArgs.push(normalizedPrompt);
      }
    }

    endTotalTiming();
    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true,
      promptText,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    const endTiming = timeStart('getCommandSpec');
    const endCliPath = timeStart('getCommandSpec: resolve cliPath');
    const cliPath = this.cliPath; // This is lazy-loaded, may trigger PathManager.getClaudeCliPath()
    endCliPath();
    const shouldRunWithNode = /\.(m?js|cjs)$/i.test(cliPath);
    const result = shouldRunWithNode
      ? {
          commandExecutable: nodeExecutable,
          commandArgs: [cliPath, ...sanitized.cliArgs],
        }
      : {
          commandExecutable: cliPath,
          commandArgs: sanitized.cliArgs,
        };
    endTiming();
    return result;
  }

  private resolveHostConfigDir(explicitDir?: string): string {
    if (explicitDir && explicitDir.trim().length > 0) {
      return explicitDir;
    }
    return process.env.CLAUDE_CONFIG_DIR || PathManager.getClaudeConfigDir();
  }

  private findGitRoot(startPath: string): string | null {
    let current = path.resolve(startPath);

    while (true) {
      const gitPath = path.join(current, '.git');
      if (fs.existsSync(gitPath)) {
        return current;
      }

      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }

    return null;
  }

  private resolveClaudeProjectPath(params: {
    projectPath: string;
    hostHomeDir?: string;
    env?: Record<string, string | undefined>;
  }): string {
    const candidateWorkingDirectory =
      params.env?.AGLIT_WORKING_DIRECTORY && params.env.AGLIT_WORKING_DIRECTORY.trim().length > 0
        ? params.env.AGLIT_WORKING_DIRECTORY
        : params.projectPath;
    const normalizedWorkingDirectory = path.resolve(candidateWorkingDirectory);
    const gitRoot = this.findGitRoot(normalizedWorkingDirectory);
    if (gitRoot) {
      return gitRoot;
    }

    // Claude treats non-repo directories as part of the user's home-level project.
    const fallbackHome =
      params.hostHomeDir ||
      params.env?.HOME ||
      process.env.HOME ||
      process.env.USERPROFILE ||
      os.homedir();
    return path.resolve(fallbackHome);
  }

  private normalizeClaudeProjectKey(projectPath: string): string {
    const resolved = path.resolve(projectPath);
    return process.platform === 'win32' ? resolved.replace(/\\/g, '/') : resolved;
  }

  private isAglitManagedServer(name: unknown): name is string {
    return typeof name === 'string' && name.startsWith('aglit-');
  }

  private pruneAglitServersInPlace(
    servers: Record<string, unknown> | undefined,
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

  private pruneAglitServerNamesInList(
    values: unknown,
    serverNameToKeep: string
  ): { list: string[]; removed: number } {
    if (!Array.isArray(values)) {
      return { list: [], removed: 0 };
    }

    let removed = 0;
    const deduped: string[] = [];
    const seen = new Set<string>();

    for (const value of values) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        continue;
      }
      const normalized = value.trim();
      if (this.isAglitManagedServer(normalized) && normalized !== serverNameToKeep) {
        removed += 1;
        continue;
      }
      if (!seen.has(normalized)) {
        deduped.push(normalized);
        seen.add(normalized);
      }
    }

    return { list: deduped, removed };
  }

  private ensureSettingsMcpServerRegistration(
    configDir: string,
    serverName: string,
    params: HostConfigParams
  ): void {
    try {
      const settingsPath = path.join(configDir, 'settings.json');
      let settings: Record<string, unknown> = {};
      if (fs.existsSync(settingsPath)) {
        const raw = fs.readFileSync(settingsPath, 'utf8').trim();
        if (raw) {
          settings = JSON.parse(raw);
        }
      }

      const existingServers =
        settings.mcpServers && typeof settings.mcpServers === 'object'
          ? ({ ...(settings.mcpServers as Record<string, unknown>) } as Record<string, unknown>)
          : {};

      const removedOldServers = this.pruneAglitServersInPlace(existingServers, serverName);

      const env: Record<string, string> = {
        AGLIT_SESSION_PATH: params.sessionPath,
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

      const nodeExecutable = PathManager.getNodeExecutablePathShort();
      const serverConfig = {
        type: 'stdio',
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
      };

      const previousServerConfig = existingServers[serverName];
      const nextServers = {
        ...existingServers,
        [serverName]: serverConfig,
      };
      const previousSerialized = previousServerConfig
        ? JSON.stringify(previousServerConfig)
        : undefined;
      const nextSerialized = JSON.stringify(serverConfig);
      const serversChanged = removedOldServers > 0 || previousSerialized !== nextSerialized;

      if (!serversChanged) {
        return;
      }

      settings = {
        ...settings,
        mcpServers: nextServers,
      };
      ensureFileWithContent(settingsPath, JSON.stringify(settings, null, 2));
      console.log(`[ClaudeAdapter] Updated Claude settings MCP servers at ${settingsPath}`);
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to update Claude settings MCP servers:`, error);
    }
  }

  buildConfig(params: ConfigParams): object {
    const endBuildConfigTiming = timeStart('buildConfig (internal)');
    const serverName = this.generateServerName(params.agentId, params.env);
    const configDir = this.resolveHostConfigDir(params.env?.CLAUDE_CONFIG_DIR);
    const projectConfigPath = this.normalizeClaudeProjectKey(
      this.resolveClaudeProjectPath({
        projectPath: params.projectPath,
        hostHomeDir: params.hostHomeDir,
        env: params.env,
      })
    );
    const endReadExisting = timeStart('readExistingConfig');
    const existingConfig = this.readExistingConfig(configDir);
    endReadExisting();
    const projects = existingConfig.projects ?? {};
    const sessionProjectPath = this.normalizeClaudeProjectKey(params.projectPath);
    const projectConfigPaths = Array.from(new Set([projectConfigPath, sessionProjectPath]));

    const env: Record<string, string> = {
      AGLIT_SESSION_PATH: params.projectPath,
    };

    // Include model if specified
    if (params.env?.AGLIT_MODEL) {
      env.AGLIT_MODEL = params.env.AGLIT_MODEL;
    }

    // Include PATH so MCP server can find executables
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

    // Debug: verify AGLIT_AGENT_CONFIG_FILE is set in MCP server env
    if (env.AGLIT_AGENT_CONFIG_FILE) {
      console.log(
        `⏱️ [ClaudeAdapter:TIMING] AGLIT_AGENT_CONFIG_FILE set in MCP config: ${env.AGLIT_AGENT_CONFIG_FILE}`
      );
    } else if (env.AGLIT_AGENT_CONFIG) {
      console.log(
        `⏱️ [ClaudeAdapter:TIMING] AGLIT_AGENT_CONFIG set in MCP config (${env.AGLIT_AGENT_CONFIG.length} chars)`
      );
    }

    // Use short path format on Windows to avoid issues with spaces in paths
    const nodeExecutable = PathManager.getNodeExecutablePathShort();
    console.log(`[ClaudeAdapter] Using node executable for MCP server: ${nodeExecutable}`);
    for (const targetProjectPath of projectConfigPaths) {
      const projectEntry = projects[targetProjectPath] ?? {
        mcpServers: {},
        hasTrustDialogAccepted: true,
        bypassPermissionsModeAccepted: true,
        enabledMcpServers: [],
        enabledMcpjsonServers: [],
        disabledMcpServers: [],
        disabledMcpjsonServers: [],
      };

      projectEntry.mcpServers = projectEntry.mcpServers ?? {};
      this.pruneAglitServersInPlace(projectEntry.mcpServers, serverName);
      projectEntry.mcpServers[serverName] = {
        type: 'stdio',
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
      };

      if (params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY) {
        projectEntry.description = params.env.AGLIT_TERMINAL_PROFILE_SUMMARY;
      }

      const ensureArray = (key: string): string[] => {
        const { list } = this.pruneAglitServerNamesInList(projectEntry[key], serverName);
        projectEntry[key] = list;
        return list;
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

      projects[targetProjectPath] = projectEntry;
    }

    endBuildConfigTiming();
    return {
      ...existingConfig,
      projects,
    };
  }

  private readExistingConfig(configDir: string): any {
    try {
      const configPath = path.join(configDir, '.claude.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to read existing host Claude config:`, error);
    }
    return {};
  }

  private cleanupOldAglitProjects(config: any, currentSessionPath: string): any {
    if (!config.projects || typeof config.projects !== 'object') {
      return config;
    }

    const projects = config.projects;
    const projectKeys = Object.keys(projects);
    const normalizeForCompare = (value: string): string => {
      const resolved = path.resolve(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    const normalizedCurrentSessionPath = normalizeForCompare(currentSessionPath);
    const normalizedCurrentSessionsDir = normalizeForCompare(path.dirname(currentSessionPath));
    let removedCount = 0;
    const cleanedProjects: any = {};

    for (const key of projectKeys) {
      const normalizedKey = normalizeForCompare(key);
      const isLegacyAglitSession = normalizedKey.includes('.aglit-ai');
      const isCurrentSessionsSibling =
        normalizeForCompare(path.dirname(key)) === normalizedCurrentSessionsDir;
      const isManagedSessionKey = isLegacyAglitSession || isCurrentSessionsSibling;

      if (!isManagedSessionKey || normalizedKey === normalizedCurrentSessionPath) {
        cleanedProjects[key] = projects[key];
        continue;
      }

      removedCount += 1;
    }

    if (removedCount > 0) {
      console.log(`🧹 [ClaudeAdapter] Cleaned up ${removedCount} old Aglit AI session projects`);
    }

    return {
      ...config,
      projects: cleanedProjects,
    };
  }

  writeConfigToHost(params: HostConfigParams): void {
    const endTotalTiming = timeStart('writeConfigToHost (total)');
    try {
      const endResolveConfigDir = timeStart('resolveHostConfigDir');
      const configDir = this.resolveHostConfigDir(params.env?.CLAUDE_CONFIG_DIR);
      const configPath = path.join(configDir, '.claude.json');
      endResolveConfigDir();

      // Build the merged config (only modifying the projects section, preserving everything else)
      const endBuildConfig = timeStart('buildConfig');
      let mergedConfig = this.buildConfig({
        agentId: params.agentId,
        sessionId: params.sessionId,
        commandPath: params.mcpStandalonePath,
        projectPath: params.sessionPath,
        hostHomeDir: params.hostHomeDir,
        env: params.env,
      });
      endBuildConfig();

      // Cleanup old Aglit AI session projects to prevent config file bloat
      // Removes all old Aglit AI sessions, keeps only the current one and user's real projects
      const endCleanup = timeStart('cleanupOldAglitProjects');
      mergedConfig = this.cleanupOldAglitProjects(mergedConfig, params.sessionPath);
      endCleanup();

      const endWriteConfig = timeStart('writeConfigFile (mkdirSync + writeFileSync)');
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      const serialized = JSON.stringify(mergedConfig, null, 2);
      ensureFileWithContent(configPath, serialized);
      endWriteConfig();
      console.log(
        `[ClaudeAdapter] Updated Claude config at ${configPath} for session ${params.sessionId}`
      );

      const endSettingsRegistration = timeStart('ensureSettingsMcpServerRegistration');
      this.ensureSettingsMcpServerRegistration(
        configDir,
        this.generateServerName(params.agentId, params.env),
        params
      );
      endSettingsRegistration();

      // Keep .credentials.json synchronized with Keychain when local credentials are
      // missing or explicitly expired. Never overwrite a usable local credential blob.
      const endKeychainSync = timeStart('keychainCredentialsSync');
      try {
        const { execFile } = require('child_process');
        const username = os.userInfo().username;
        const credentialsPath = path.join(configDir, '.credentials.json');
        const credentialsPathExists = fs.existsSync(credentialsPath);
        let existingMetadata: ClaudeCredentialMetadata = {
          hasToken: false,
          expiresAtMs: null,
          isExpired: null,
        };

        if (credentialsPathExists) {
          try {
            const existingContent = fs.readFileSync(credentialsPath, 'utf8');
            existingMetadata = this.getCredentialMetadata(existingContent);
          } catch (readError) {
            console.warn(
              `⚠️ [ClaudeAdapter] Failed to read existing credentials at ${credentialsPath}:`,
              readError
            );
          }
        }

        const forceCredentialResync = this.consumeCredentialResyncFlag();
        if (forceCredentialResync) {
          console.log(
            `ℹ️ [ClaudeAdapter] Forcing one-time credential resync from Keychain after auth failure`
          );
        }

        const existingAppearsUsable =
          !forceCredentialResync &&
          existingMetadata.hasToken &&
          existingMetadata.isExpired !== true;
        if (existingAppearsUsable) {
          console.log(
            `ℹ️ [ClaudeAdapter] Keeping existing credentials in ${credentialsPath}; skipping keychain sync`
          );
        } else {
          // When local credentials are missing/expired, bypass cache to avoid stale token loops
          // right after relogin.
          const credentialsJson = this.getKeychainCredentials({
            forceRefresh: true,
            configDir,
          });
          if (credentialsJson) {
            const keychainMetadata = this.getCredentialMetadata(credentialsJson);
            const keychainLooksUsable =
              keychainMetadata.hasToken && keychainMetadata.isExpired !== true;

            let shouldOverwrite = false;
            if (forceCredentialResync) {
              shouldOverwrite = keychainLooksUsable;
            } else if (!existingMetadata.hasToken) {
              shouldOverwrite = keychainMetadata.hasToken;
            } else if (existingMetadata.isExpired === true) {
              if (keychainLooksUsable) {
                shouldOverwrite = true;
              } else if (
                keychainMetadata.expiresAtMs !== null &&
                existingMetadata.expiresAtMs !== null &&
                keychainMetadata.expiresAtMs > existingMetadata.expiresAtMs
              ) {
                shouldOverwrite = true;
              }
            }

            if (shouldOverwrite) {
              fs.writeFileSync(credentialsPath, credentialsJson, { mode: 0o600 });
              console.log(
                `✅ [ClaudeAdapter] Copied OAuth credentials from Keychain to ${credentialsPath}`
              );
            } else {
              console.log(
                `ℹ️ [ClaudeAdapter] Skipped Keychain overwrite for ${credentialsPath}; existing credentials remain source of truth`
              );
            }

            // Claude Code can create per-project hashed keychain entries; keep
            // those in sync after we accept a newer primary credential blob.
            if (shouldOverwrite && keychainLooksUsable) {
              const updateHashedEntriesAsync = () => {
                const hashedServices = listClaudeCredentialHashedServiceNames();
                for (const serviceName of hashedServices) {
                  execFile(
                    'security',
                    [
                      'add-generic-password',
                      '-U',
                      '-s',
                      serviceName,
                      '-a',
                      username,
                      '-w',
                      credentialsJson,
                    ],
                    { encoding: 'utf8' },
                    (error: Error | null) => {
                      if (error) {
                        verboseLog(
                          `⚠️ [ClaudeAdapter] Failed to update keychain entry ${serviceName}:`,
                          error
                        );
                        return;
                      }
                      verboseLog(`✅ [ClaudeAdapter] Async updated keychain entry: ${serviceName}`);
                    }
                  );
                }
              };

              // Fire and forget - don't wait for this
              setImmediate(updateHashedEntriesAsync);
            }
          }
        }
      } catch (error) {
        console.warn(`⚠️ [ClaudeAdapter] Failed to copy credentials from Keychain:`, error);
      }
      endKeychainSync();

      const projectLogPath = params.env?.CLAUDE_PROJECT_LOG_PATH;
      if (projectLogPath) {
        const endProjectLog = timeStart('ensureProjectLogPath');
        try {
          fs.mkdirSync(path.dirname(projectLogPath), { recursive: true, mode: 0o700 });
          if (!fs.existsSync(projectLogPath)) {
            fs.writeFileSync(projectLogPath, '', 'utf8');
          }
        } catch (error) {
          console.warn(
            `⚠️ [ClaudeAdapter] Failed to ensure project log path ${projectLogPath}:`,
            error
          );
        }
        endProjectLog();
      }
      endTotalTiming();
    } catch (error) {
      endTotalTiming();
      console.warn(`⚠️ [ClaudeAdapter] Failed to write host Claude config:`, error);
    }
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const endTiming = timeStart('buildEnvironment');
    const debugDir = path.join(context.sessionPath, '.claude-debug');
    const debugLogPath = path.join(debugDir, `${context.sessionId}.log`);
    // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
    // This is critical because the server may run on different ports in dev vs production.
    const serverPort =
      (
        process.env.SERVER_PORT ||
        process.env.PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49117';

    const env: Record<string, string> = {
      CLAUDE_SESSION_PATH: context.sessionPath,
      CLAUDE_SESSION_ID: context.sessionId,
      CLAUDE_CODE_DEBUG_LOGS_DIR: debugLogPath,
      CLAUDE_CONFIG_DIR: PathManager.getClaudeConfigDir(),
      AGLIT_WORKING_DIRECTORY: context.workingDirectory,
      // Pass the server port so MCP stdio server connects to the right backend
      SERVER_PORT: serverPort,
      // Note: We intentionally do NOT set MCP_TIMEOUT or MCP_TOOL_TIMEOUT here.
      // Very large timeout values (e.g., 100 years in ms) can cause integer overflow
      // issues in Claude Code's timeout handling, leading to immediate timeouts.
      // Let Claude Code use its default timeout values instead.
    };

    // Always pass the resolved user data path so MCP stdio uses the correct root.
    env.AGLIT_USER_DATA_PATH = PathManager.getUserDataPath();

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    endTiming();
    return env;
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    verboseLog(
      `[ClaudeAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    verboseLog(`[ClaudeAdapter] Session files located at ${sessionPath}`);

    const debugDir = path.join(sessionPath, '.claude-debug');
    try {
      fs.mkdirSync(debugDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(`[ClaudeAdapter] Failed to ensure Claude debug directory ${debugDir}:`, error);
    }
    const debugLogFile = path.join(debugDir, `${sessionId}.log`);
    try {
      const fd = fs.openSync(debugLogFile, 'a');
      fs.closeSync(fd);
      fs.chmodSync(debugLogFile, 0o600);
    } catch (error) {
      console.warn(
        `[ClaudeAdapter] Failed to ensure Claude debug log file ${debugLogFile}:`,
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
      // Don't call appendAssistantOutput here - we've already emitted text_delta events
      // during streaming. Only emit the final message_added event.
      safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          id: `claude-${Date.now()}`,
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

    // Handle stream_event wrapper from --include-partial-messages flag
    // These contain content_block_delta events with streaming text
    if (event.type === 'stream_event' && event.event?.type === 'content_block_delta') {
      const delta = event.event.delta;
      if (delta?.type === 'text_delta' && delta.text) {
        const state = ensureState();
        state.text += delta.text;
        appendAssistantOutput(delta.text);
        return { handled: true, suppressDefault: true };
      }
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
      // Best-effort: capture auth-required errors so we can surface a dedicated provider_error
      // event on process exit (this triggers the UI relogin/account dialog).
      const isAuthError = this.captureAuthErrorHint(message, sessionId, 'error_event');

      // Check if this is a "Prompt is too long" error
      const isPromptTooLongError =
        message.toLowerCase().includes('prompt') && message.toLowerCase().includes('too long');

      if (isAuthError) {
        finalizeState(state);
        this.streamSessions.delete(sessionId);
        return { handled: true };
      }

      if (isPromptTooLongError) {
        appendAssistantOutput(
          `\n⚠️ Claude reported an error: ${message}\n\n` +
            `💡 Note: The prompt exceeded Claude's context window. The ClaudeAdapter now automatically ` +
            `truncates prompts to ~500K characters (≈166K tokens) to prevent this error. ` +
            `If you're still seeing this error, the system prompt or tool definitions may be very large.\n`
        );
      } else {
        appendAssistantOutput(`\n⚠️ Claude reported an error: ${message}\n`);
      }

      finalizeState(state);
      this.streamSessions.delete(sessionId);
      return { handled: true };
    }

    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    // For Claude, we need to use stream-json input format
    const cliArgs = [...sanitizedArgs.cliArgs];
    let promptText: string | undefined;

    // If in print mode, remove the prompt argument (last argument) and extract it
    if (cliArgs.includes('--print')) {
      // The prompt is the last argument after all flags
      // Find the last argument that doesn't start with --
      let promptIndex = -1;
      for (let i = cliArgs.length - 1; i >= 0; i--) {
        if (!cliArgs[i].startsWith('-')) {
          promptIndex = i;
          break;
        }
      }

      if (promptIndex !== -1) {
        promptText = cliArgs[promptIndex];
        cliArgs.splice(promptIndex, 1);
      }

      // Ensure stream-json input format
      const inputFormatIndex = cliArgs.findIndex(arg => arg === '--input-format');
      if (inputFormatIndex !== -1) {
        cliArgs[inputFormatIndex + 1] = 'stream-json';
      } else {
        cliArgs.push('--input-format', 'stream-json');
      }

      // Ensure stream-json output format
      const outputFormatIndex = cliArgs.findIndex(arg => arg === '--output-format');
      if (outputFormatIndex !== -1) {
        cliArgs[outputFormatIndex + 1] = 'stream-json';
      } else {
        cliArgs.push('--output-format', 'stream-json');
      }

      // Ensure --verbose is present (required for stream-json output in print mode)
      if (!cliArgs.includes('--verbose')) {
        cliArgs.push('--verbose');
      }
    }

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
    // For Claude with stream-json, build the structured message
    const fs = require('fs');
    console.log('[ClaudeAdapter] buildStdinContent called:', {
      path: imageAttachment.path,
      mimeType: imageAttachment.mimeType,
      prompt: imageAttachment.prompt,
      promptLength: imageAttachment.prompt?.length,
    });
    try {
      const imageData = fs.readFileSync(imageAttachment.path, { encoding: 'base64' });
      console.log('[ClaudeAdapter] Image read successfully, base64 length:', imageData.length);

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
      console.log('[ClaudeAdapter] Built stdin JSON, length:', stdinJson.length);
      console.log('[ClaudeAdapter] Stdin preview (first 500 chars):', stdinJson.substring(0, 500));
      return stdinJson;
    } catch (error) {
      console.error('[ClaudeAdapter] Failed to read image for stdin:', error);
      return null;
    }
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.streamSessions.delete(context.sessionId);
    this.authErrorHints.delete(context.sessionId);
  }

  handleStdoutChunk(_payload: StdoutChunkPayload, _context: AdapterInvocationContext): void {
    // Claude currently doesn't emit additional stdout information outside of JSON events.
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    // Claude CLI prints some auth errors to stderr; capture them so the UI can trigger relogin.
    const value = payload?.stripped || payload?.raw;
    if (typeof value === 'string' && value.trim()) {
      this.captureAuthErrorHint(value, context.sessionId, 'stderr');
    }
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { sessionId, safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    if (event.type === 'system' && event.subtype === 'init') {
      verboseLog('✅ [Claude] Session init:', event.session_id);
      return { handled: true };
    }

    if (event.type === 'assistant' && event.message?.content) {
      // Check if we're in streaming mode - if so, skip re-logging text
      // because handleClaudeStreamEvent already processed it via content_block_delta
      const isStreaming = this.streamSessions.has(sessionId);

      for (const content of event.message.content) {
        if (content.type === 'tool_use') {
          void mirrorProviderReadTool({
            context,
            provider: 'claude',
            toolName: content.name,
            toolInput: content.input,
            toolUseId: content.id ?? content.tool_use_id,
          });
          verboseLog(`⏭️  [Claude] Ignoring provider-reported tool invocation ${content.name}`);
          continue;
        }

        if (content.type === 'text' && content.text) {
          // If Claude CLI returns an auth error as an "assistant" text message,
          // capture it so we can emit a provider_error event with status/details.
          const isAuthError = this.captureAuthErrorHint(content.text, sessionId, 'assistant_text');
          if (isAuthError) {
            continue;
          }
          // Skip if we're streaming - the text was already emitted via stream events
          if (isStreaming) {
            verboseLog(
              `⏭️  [Claude] Skipping duplicate text from 'assistant' event (already streamed)`
            );
            continue;
          }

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
          verboseLog(
            `⏭️  [Claude] Ignoring provider-reported tool result for ${content.tool_use_id}`
          );
        }
      }
      return { handled: true };
    }

    if (event.type === 'result') {
      verboseLog('💰 [Claude] Cost:', event.total_cost_usd, 'Usage:', event.usage);
      return { handled: true };
    }

    return null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    // Ensure any accumulated streaming text is logged before exit
    const state = this.streamSessions.get(context.sessionId);
    if (state && state.text && state.text.trim() && !state.logged) {
      const trimmed = state.text.trim();
      context.logAssistantMessage(trimmed);
      // Don't call appendAssistantOutput - text was already streamed via text_delta events
      // Just emit the message_added event to save to conversation history
      context.safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          id: `claude-exit-${Date.now()}`,
          createdAt: new Date().toISOString(),
        },
      });
      state.logged = true;
    }
    this.streamSessions.delete(context.sessionId);

    // If we detected an auth-required hint during the run, emit a provider_error payload
    // with a concrete status code so the frontend can pop the account/relogin dialog.
    // Skip if the process was killed (user stopped the session).
    const captured = this.authErrorHints.get(context.sessionId);
    this.authErrorHints.delete(context.sessionId);
    if (captured && !context.exitSignal) {
      const status = captured.status;
      if (status === 401) {
        this.invalidateKeychainCache('claude-auth-401');
        this.markCredentialResyncNeeded('claude-auth-401');
      }
      const guidance =
        status === 401
          ? '⚠️ Claude authentication expired (token expired). Please log in again to continue.'
          : '⚠️ Claude account verification required. Please verify or log in again to continue.';
      const detail =
        captured.detail && captured.detail.trim().length > 0
          ? this.truncateForDisplay(captured.detail.trim(), 1800)
          : undefined;
      return {
        providerEvent: {
          type: 'provider_error',
          message: guidance,
          details: {
            status,
            ...(detail ? { detail } : {}),
            capturedAt: captured.capturedAt,
          },
        },
      };
    }
  }

  private captureAuthErrorHint(
    text: string,
    sessionId: string,
    source: 'assistant_text' | 'stderr' | 'error_event'
  ): boolean {
    if (!text || typeof text !== 'string') {
      return false;
    }
    const normalized = text.trim().toLowerCase();
    if (!normalized) {
      return false;
    }

    // Typical Claude CLI error output examples:
    // - "API Error: 401 {... OAuth token has expired ...} · Please run /login"
    // - structured JSON containing "authentication_error"
    const hasStrongAuthKeyword =
      normalized.includes('authentication_error') ||
      normalized.includes('oauth token') ||
      normalized.includes('token has expired') ||
      normalized.includes('token expired') ||
      normalized.includes('expired token') ||
      normalized.includes('invalid_api_key') ||
      normalized.includes('invalid api key') ||
      normalized.includes('please run /login') ||
      normalized.includes('run /login') ||
      normalized.includes('login required') ||
      normalized.includes('refresh your existing token') ||
      normalized.includes('account verification required') ||
      normalized.includes('verification required');
    const hasWeakAuthKeyword =
      normalized.includes('unauthorized') ||
      normalized.includes('invalid token') ||
      normalized.includes('forbidden') ||
      normalized.includes('permission denied');
    const hasStatusCode = /\b(401|403)\b/.test(normalized);
    const hasStatusContext =
      normalized.includes('api error') ||
      normalized.includes('http ') ||
      normalized.includes('status ') ||
      normalized.includes('error ') ||
      normalized.includes('forbidden');

    // Avoid false positives where the assistant is merely discussing 401/403 in text.
    // For assistant_text we require clear auth context; for stderr/error events we also allow status codes.
    const looksAuthy =
      source === 'assistant_text'
        ? hasStrongAuthKeyword ||
          normalized.includes('api error: 401') ||
          normalized.includes('api error: 403')
        : hasStrongAuthKeyword || hasWeakAuthKeyword || (hasStatusCode && hasStatusContext);

    if (!looksAuthy) {
      return false;
    }

    if (this.authErrorHints.has(sessionId)) {
      return true;
    }

    const statusMatch = normalized.match(/\b(401|403)\b/);
    const indicatesVerification =
      normalized.includes('account verification required') ||
      normalized.includes('verification required') ||
      normalized.includes('verify your account');
    const statusValue = statusMatch
      ? Number(statusMatch[1])
      : normalized.includes('403') || indicatesVerification
        ? 403
        : 401;
    const status = statusValue === 403 ? (403 as const) : (401 as const);
    this.authErrorHints.set(sessionId, {
      status,
      detail: text,
      capturedAt: new Date().toISOString(),
    });
    return true;
  }

  private truncateForDisplay(value: string, maxChars: number): string {
    if (value.length <= maxChars) {
      return value;
    }
    return `${value.slice(0, maxChars)}…`;
  }
}
