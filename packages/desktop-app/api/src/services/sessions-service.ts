import {
  AgentConfig,
  ConversationLogEntry,
  SessionConversation,
  SessionHistoryQuery,
  SessionHistoryResponse,
  SessionLiveStreamSnapshot,
  SessionMessage,
  SessionMetadata,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { AgentManagementService } from './agent/agent-management-service';
import { FileStorageManager } from './core/file-storage-manager';
import { readSessionConfig } from '../utils/session-config-utils';
import { WarmSessionManager } from './core/warm-session-manager';

type ExtractedLLMInfo = {
  provider: string;
  model?: string;
  agentVersion?: number;
  profiles?: {
    browserProfileId?: string;
    terminalProfileId?: string;
  };
};

interface ConversationCacheEntry {
  conversation: SessionConversation;
  lastModified: number;
}

/**
 * Service for scanning filesystem session directories and reconstructing
 * conversation history from tool execution logs and conversation.jsonl files.
 */
@injectable()
export class SessionsService {
  private lastScanTime: Date | null = null;
  private conversationCache: Map<string, ConversationCacheEntry> = new Map();
  private agentNameCache: Map<string, string> = new Map();
  private userAgentCacheLoaded = false;

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('WarmSessionManager') private warmSessionManager?: WarmSessionManager
  ) {}

  /**
   * Get recent conversations across all agents
   */
  async getRecentConversations(query: SessionHistoryQuery = {}): Promise<SessionHistoryResponse> {
    const {
      agentId,
      limit = 20,
      sortBy = 'lastActivity',
      sortOrder = 'desc',
      includeMessages = false,
      includeToolExecutions = false,
    } = query;

    // Scan all sessions
    const sessions = await this.scanAllSessions(agentId);

    // Convert to conversations
    const conversations: SessionConversation[] = [];
    for (const session of sessions) {
      try {
        const conversation = await this.reconstructConversation(session, {
          includeMessages,
          includeToolExecutions,
        });
        if (conversation) {
          conversations.push(conversation);
        }
      } catch (error) {
        console.warn(
          `⚠️  [SessionHistoryService] Failed to reconstruct conversation for session ${session.sessionId}:`,
          error
        );
      }
    }

    // Deduplicate conversations by session ID (keep the most recently active one)
    // This can happen when the same session UUID exists under multiple agents (e.g., 'default' and actual agent)
    const deduped = new Map<string, SessionConversation>();
    for (const conversation of conversations) {
      const existing = deduped.get(conversation.id);
      if (!existing || conversation.lastActivity > existing.lastActivity) {
        deduped.set(conversation.id, conversation);
      }
    }
    const uniqueConversations = Array.from(deduped.values());

    // Sort conversations
    uniqueConversations.sort((a, b) => {
      const aValue = sortBy === 'startTime' ? a.startTime : a.lastActivity;
      const bValue = sortBy === 'startTime' ? b.startTime : b.lastActivity;
      const comparison = aValue.getTime() - bValue.getTime();
      return sortOrder === 'asc' ? comparison : -comparison;
    });

    // Limit results
    const limitedConversations = uniqueConversations.slice(0, limit);

    this.lastScanTime = new Date();

    return {
      conversations: limitedConversations,
      totalCount: conversations.length,
      scannedPaths: sessions.map(s => s.sessionPath),
      lastScanTime: this.lastScanTime,
    };
  }

  /**
   * Get a specific conversation by session ID
   */
  async getConversationById(
    sessionId: string,
    agentId: string
  ): Promise<SessionConversation | null> {
    const cacheKey = `${agentId}:${sessionId}`;
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    if (!fs.existsSync(sessionPath)) {
      console.warn(`⚠️  [SessionHistoryService] Session not found: ${sessionPath}`);
      this.conversationCache.delete(cacheKey);
      return null;
    }

    const lastModified = this.getSessionLastModified(sessionPath);
    const cachedEntry = this.conversationCache.get(cacheKey);

    if (cachedEntry && cachedEntry.lastModified >= lastModified) {
      return cachedEntry.conversation;
    }

    const metadata = await this.parseSessionMetadata(sessionPath, agentId, sessionId);
    const conversation = await this.reconstructConversation(metadata, {
      includeMessages: true,
      includeToolExecutions: true,
    });

    if (conversation) {
      this.conversationCache.set(cacheKey, { conversation, lastModified });
    } else {
      this.conversationCache.delete(cacheKey);
    }

    return conversation;
  }

  /**
   * Scan all session directories in ~/.aglit-ai/agents/
   */
  private async scanAllSessions(agentId?: string): Promise<SessionMetadata[]> {
    const agentsPath = this.storageManager.getFullFilePath(['agents']);
    const sessions: SessionMetadata[] = [];

    if (!fs.existsSync(agentsPath)) {
      console.warn(`⚠️  [SessionHistoryService] Agents directory not found: ${agentsPath}`);
      // Clear cache if agents directory doesn't exist
      if (this.conversationCache.size > 0) {
        console.log(
          '🧹 [SessionHistoryService] Clearing cache because agents directory is missing'
        );
        this.clearCache();
      }
      return sessions;
    }

    const agents = agentId
      ? [agentId]
      : fs.readdirSync(agentsPath).filter(name => {
          const agentPath = path.join(agentsPath, name);
          return fs.statSync(agentPath).isDirectory();
        });

    for (const currentAgentId of agents) {
      const sessionsPath = this.storageManager.getFullFilePath([
        'agents',
        currentAgentId,
        'sessions',
      ]);

      if (!fs.existsSync(sessionsPath)) {
        continue;
      }

      const sessionDirs = fs.readdirSync(sessionsPath).filter(name => {
        const sessionPath = path.join(sessionsPath, name);
        return fs.statSync(sessionPath).isDirectory();
      });

      for (const sessionDir of sessionDirs) {
        const sessionPath = path.join(sessionsPath, sessionDir);
        try {
          const metadata = await this.parseSessionMetadata(sessionPath, currentAgentId, sessionDir);
          sessions.push(metadata);
        } catch (error) {
          console.warn(`⚠️  [SessionHistoryService] Failed to parse session ${sessionDir}:`, error);
        }
      }
    }

    // Clean up cache entries for sessions that no longer exist
    const scannedSessionKeys = new Set(sessions.map(s => `${s.agentId}:${s.sessionId}`));
    const cacheKeysToDelete: string[] = [];

    for (const cacheKey of this.conversationCache.keys()) {
      if (!scannedSessionKeys.has(cacheKey)) {
        cacheKeysToDelete.push(cacheKey);
      }
    }

    if (cacheKeysToDelete.length > 0) {
      console.log(
        `🧹 [SessionHistoryService] Removing ${cacheKeysToDelete.length} stale cache entries`
      );
      for (const key of cacheKeysToDelete) {
        this.conversationCache.delete(key);
      }
    }

    return sessions;
  }

  /**
   * Parse metadata from a session directory
   */
  private async parseSessionMetadata(
    sessionPath: string,
    agentId: string,
    sessionId: string
  ): Promise<SessionMetadata> {
    const stat = fs.statSync(sessionPath);
    const hasBrowserData = fs.existsSync(path.join(sessionPath, 'browser'));
    const hasTerminalData = fs.existsSync(path.join(sessionPath, 'terminal'));
    const toolUsePath = path.join(sessionPath, 'tool-use');
    const hasToolUseData = fs.existsSync(toolUsePath);
    const hasConversationLog = fs.existsSync(path.join(sessionPath, 'conversation.jsonl'));

    return {
      sessionId,
      agentId,
      sessionPath,
      createdAt: stat.birthtime,
      hasBrowserData,
      hasTerminalData,
      hasToolUseData,
      hasConversationLog,
    };
  }

  private getSessionLastModified(sessionPath: string): number {
    let lastModified = 0;

    try {
      const sessionStat = fs.statSync(sessionPath);
      lastModified = Math.max(lastModified, sessionStat.mtimeMs);
    } catch (_) {
      // Ignore errors; lastModified will remain 0
    }

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    try {
      if (fs.existsSync(conversationLogPath)) {
        const conversationStat = fs.statSync(conversationLogPath);
        lastModified = Math.max(lastModified, conversationStat.mtimeMs);
      }
    } catch (_) {
      // Ignore errors reading conversation log
    }

    const toolUsePath = path.join(sessionPath, 'tool-use');
    if (fs.existsSync(toolUsePath)) {
      try {
        const entries = fs.readdirSync(toolUsePath);
        for (const entry of entries) {
          const entryPath = path.join(toolUsePath, entry);
          try {
            const entryStat = fs.statSync(entryPath);
            lastModified = Math.max(lastModified, entryStat.mtimeMs);
          } catch (_) {
            // Ignore individual file errors
          }
        }
      } catch (_) {
        // Ignore directory read errors
      }
    }

    return lastModified;
  }

  /**
   * Reconstruct a conversation from session metadata
   */
  private async reconstructConversation(
    metadata: SessionMetadata,
    options: { includeMessages: boolean; includeToolExecutions: boolean }
  ): Promise<SessionConversation | null> {
    const {
      sessionId,
      agentId,
      sessionPath,
      createdAt,
      hasConversationLog,
      hasToolUseData,
      hasTerminalData,
    } = metadata;

    // Skip storage-only folders that only contain captured browser artifacts
    if (!hasConversationLog && !hasToolUseData && !hasTerminalData) {
      return null;
    }

    // Extract provider/model/agentVersion early so we can use it for external MCP session detection
    const { provider, model, agentVersion, profiles } = await this.extractLLMInfo(sessionPath);

    // Always load messages for title generation, even if not requested
    const allMessages = await this.loadConversationMessages(sessionPath, []);

    // Guard against empty conversation logs that were created but never populated
    if (allMessages.length === 0 && !hasToolUseData && !hasTerminalData) {
      return null;
    }

    // Load tool executions
    const toolExecutions = options.includeToolExecutions
      ? await this.loadToolExecutions(sessionPath)
      : [];

    let pausedAction: SessionPausedAction | null = null;
    if (toolExecutions.length > 0) {
      for (let index = toolExecutions.length - 1; index >= 0; index -= 1) {
        const execution = toolExecutions[index];
        if (execution.approvalStatus === 'pending') {
          const executionResult = typeof execution.result === 'string' ? execution.result : '';
          if (executionResult === 'PENDING_APPROVAL' || executionResult === '') {
            const metadata = execution.metadata as Record<string, any> | undefined;
            const resolvedId =
              metadata && typeof metadata.resolvedToolId === 'string'
                ? metadata.resolvedToolId
                : undefined;
            const message =
              metadata && typeof metadata.message === 'string' ? metadata.message : undefined;
            pausedAction = {
              id: execution.id,
              type: 'tool',
              status: 'pending',
              createdAt: execution.timestamp,
              agentId,
              sessionId,
              tool: {
                name: execution.toolName,
                resolvedId,
                arguments: execution.arguments || {},
              },
              message,
            };
            break;
          }
        }
      }
    }

    // Use messages based on options
    let messages = options.includeMessages ? allMessages : [];

    // For external MCP sessions (provider: "unknown") with tool executions but no messages,
    // add a synthetic message explaining the session
    if (
      options.includeMessages &&
      provider === 'unknown' &&
      toolExecutions.length > 0 &&
      allMessages.length === 0
    ) {
      const toolsList = toolExecutions
        .map((t, i) => `${i + 1}. **${t.toolName}** (${t.timestamp.toISOString()})`)
        .join('\n');

      messages = [
        {
          role: 'system',
          content: `**External MCP Session**

This session was invoked via MCP (Model Context Protocol) from an external provider. The agent's conversation history is not available, but tool execution records have been preserved.

**Tools Used:**
${toolsList}

*Note: The agent's response could not be kept since this was invoked via MCP from an external provider.*`,
          timestamp: createdAt,
          hidden: false,
        },
      ];
    }

    // Determine last activity
    let lastActivity = createdAt;
    if (toolExecutions.length > 0) {
      const latestToolExecution = toolExecutions[toolExecutions.length - 1];
      lastActivity = latestToolExecution.timestamp;
    }
    if (allMessages.length > 0) {
      const latestMessage = allMessages[allMessages.length - 1];
      if (latestMessage.timestamp > lastActivity) {
        lastActivity = latestMessage.timestamp;
      }
    }

    // Generate title using all messages
    const title = this.generateTitle(allMessages, toolExecutions, sessionId, provider);

    // Load agent name
    const agentName = await this.loadAgentName(sessionPath, agentId);

    // Build metadata (provider/model/agentVersion already extracted earlier)
    const hasPendingApproval = Boolean(pausedAction);

    const conversationMetadata = {
      totalToolCalls: toolExecutions.length,
      hasError: toolExecutions.some(t => t.isError),
      provider,
      ...(model ? { model } : {}),
      ...(agentVersion ? { agentVersion } : {}),
      hasPendingApproval,
      ...(profiles ? { profiles } : {}),
    };

    const liveStreamSnapshots = this.loadLiveStreamSnapshots(sessionPath, agentId, sessionId);

    return {
      id: sessionId,
      agentId,
      agentName,
      sessionPath,
      startTime: createdAt,
      lastActivity,
      title,
      messages,
      toolExecutions,
      pausedAction,
      metadata: conversationMetadata,
      liveStreamSnapshots:
        Object.keys(liveStreamSnapshots).length > 0 ? liveStreamSnapshots : undefined,
    };
  }

  /**
   * Load tool execution records from conversation.jsonl
   * (Legacy tool-use directory is no longer used - all tools are logged to conversation.jsonl)
   */
  private async loadToolExecutions(sessionPath: string): Promise<ToolExecutionRecord[]> {
    const executions: ToolExecutionRecord[] = [];

    // Load tool executions from conversation.jsonl (all provider tools logged here)
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    if (!fs.existsSync(conversationLogPath)) {
      return executions;
    }

    try {
      const content = fs.readFileSync(conversationLogPath, 'utf-8');
      const lines = content
        .trim()
        .split('\n')
        .filter(line => line.trim());
      const indexById = new Map<string, number>();

      for (const line of lines) {
        try {
          const entry: ConversationLogEntry = JSON.parse(line);
          if (entry.role === 'tool') {
            const entryMetadata = entry.metadata as Record<string, any> | undefined;
            const approvalStatus = entryMetadata?.approvalStatus as
              | 'pending'
              | 'approved'
              | 'rejected'
              | undefined;
            const provider = (entryMetadata?.provider || '').toLowerCase();
            const isAglitSynthetic = provider === 'mcp';
            const toolRecord: ToolExecutionRecord = {
              id: entry.tool_use_id || `tool-${Date.now()}`,
              toolName: entry.tool_name || 'unknown',
              arguments: entry.arguments || {},
              result: entry.content || '',
              isError: entry.is_error || false,
              timestamp: new Date(entry.timestamp),
              filePath: conversationLogPath,
              metadata: entry.metadata,
              provider,
              approvalStatus:
                approvalStatus || (entry.content === 'PENDING_APPROVAL' ? 'pending' : undefined),
            };

            const toolUseFilePath =
              typeof entryMetadata?.toolUseFilePath === 'string'
                ? entryMetadata.toolUseFilePath
                : undefined;
            if (toolUseFilePath && fs.existsSync(toolUseFilePath)) {
              try {
                const rawToolContent = fs.readFileSync(toolUseFilePath, 'utf-8');
                const parsedToolData = JSON.parse(rawToolContent);
                (toolRecord as any).fullToolData = parsedToolData;
                if (
                  (toolRecord.result === null ||
                    typeof toolRecord.result === 'undefined' ||
                    toolRecord.result === '') &&
                  parsedToolData?.response
                ) {
                  toolRecord.result = parsedToolData.response;
                }
              } catch (toolDataError) {
                console.warn(
                  `⚠️  [SessionHistoryService] Failed to hydrate tool execution from ${toolUseFilePath}:`,
                  toolDataError
                );
              }
            }

            const executionId = toolRecord.id;
            const existingIndex = executionId ? indexById.get(executionId) : undefined;
            const isFinalStatus =
              toolRecord.approvalStatus && toolRecord.approvalStatus !== 'pending';

            if (existingIndex !== undefined) {
              const existing = executions[existingIndex];
              const existingIsFinal =
                existing.approvalStatus && existing.approvalStatus !== 'pending';

              if (
                isFinalStatus ||
                (!existingIsFinal && toolRecord.result && toolRecord.result !== 'PENDING_APPROVAL')
              ) {
                executions[existingIndex] = {
                  ...existing,
                  ...toolRecord,
                  approvalStatus: toolRecord.approvalStatus ?? existing.approvalStatus,
                  result: toolRecord.result ?? existing.result,
                  isError: toolRecord.isError,
                } as ToolExecutionRecord;

                if (executionId) {
                  indexById.set(executionId, existingIndex);
                }

                // No need to mutate pausedAction here – handled after executions are loaded
              }
            } else {
              executions.push(toolRecord);
              if (executionId) {
                indexById.set(executionId, executions.length - 1);
              }
            }
          }
        } catch (error) {
          console.warn(`⚠️  [SessionHistoryService] Failed to parse conversation log line:`, error);
        }
      }
    } catch (error) {
      console.warn(`⚠️  [SessionHistoryService] Failed to read conversation.jsonl:`, error);
    }

    console.log(
      `📊 [SessionHistoryService] Loaded ${executions.length} tool executions from ${conversationLogPath}`
    );

    if (executions.length === 0) {
      const legacyExecutions = await this.loadLegacyToolExecutions(sessionPath);
      if (legacyExecutions.length > 0) {
        console.log(
          `📼 [SessionHistoryService] Using legacy tool-use fallback for ${legacyExecutions.length} entries`
        );
        return legacyExecutions;
      }
    }

    return executions;
  }

  private loadLiveStreamSnapshots(
    sessionPath: string,
    agentId: string,
    sessionId: string
  ): Record<string, SessionLiveStreamSnapshot> {
    try {
      const snapshotsPath = path.join(sessionPath, 'live-streams', 'state.json');
      if (!fs.existsSync(snapshotsPath)) {
        return {};
      }

      const raw = fs.readFileSync(snapshotsPath, 'utf-8');
      if (!raw.trim()) {
        return {};
      }

      const parsed = JSON.parse(raw) as Record<string, any>;
      const result: Record<string, SessionLiveStreamSnapshot> = {};

      for (const [streamId, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }

        const media = entry.media;
        if (!media || typeof media !== 'object') {
          continue;
        }

        if (media.kind === 'image' || media.kind === 'video') {
          if (typeof media.path !== 'string' || media.path.length === 0) {
            continue;
          }
        } else if (media.kind === 'text') {
          if (typeof media.text !== 'string') {
            continue;
          }
        } else {
          continue;
        }

        const normalized: SessionLiveStreamSnapshot = {
          streamId,
          streamType:
            entry.streamType === 'browser' ||
            entry.streamType === 'app' ||
            entry.streamType === 'desktop' ||
            entry.streamType === 'terminal'
              ? entry.streamType
              : 'other',
          title:
            typeof entry.title === 'string' && entry.title.length > 0 ? entry.title : 'Live Stream',
          toolName: typeof entry.toolName === 'string' ? entry.toolName : null,
          status:
            entry.status === 'running' ||
            entry.status === 'ended' ||
            entry.status === 'completed' ||
            entry.status === 'error'
              ? entry.status
              : 'completed',
          updatedAt:
            typeof entry.updatedAt === 'number'
              ? new Date(entry.updatedAt).toISOString()
              : typeof entry.updatedAt === 'string'
                ? entry.updatedAt
                : undefined,
          media:
            media.kind === 'text'
              ? {
                  kind: 'text',
                  text: media.text,
                  label: typeof media.label === 'string' ? media.label : null,
                  format: typeof media.format === 'string' ? media.format : undefined,
                  metadata:
                    media.metadata && typeof media.metadata === 'object' ? media.metadata : null,
                }
              : {
                  kind: media.kind,
                  path: typeof media.path === 'string' ? media.path : '',
                  mimeType: typeof media.mimeType === 'string' ? media.mimeType : undefined,
                  label: typeof media.label === 'string' ? media.label : null,
                  metadata:
                    media.metadata && typeof media.metadata === 'object' ? media.metadata : null,
                },
        };

        if (normalized.media.kind === 'image' || normalized.media.kind === 'video') {
          if (!normalized.media.path) {
            continue;
          }

          let localPath: string | null =
            typeof media.localPath === 'string' && media.localPath.length > 0
              ? media.localPath
              : null;

          if (!localPath) {
            const rawPath = typeof media.path === 'string' ? media.path : '';
            if (rawPath.startsWith('aglit-session://')) {
              const relative = rawPath.replace('aglit-session://', '').split('/').filter(Boolean);
              if (relative.length >= 4) {
                const assetSegments = relative.slice(4);
                localPath = path.join(sessionPath, ...assetSegments);
              }
            } else if (rawPath.startsWith('/session-assets/')) {
              const assetSegments = rawPath.split('/').slice(4);
              if (assetSegments.length > 0) {
                localPath = path.join(sessionPath, ...assetSegments);
              }
            } else if (rawPath.startsWith('/')) {
              localPath = rawPath;
            }
          }

          if (localPath && fs.existsSync(localPath)) {
            try {
              const buffer = fs.readFileSync(localPath);
              const base64 = buffer.toString('base64');
              const mimeType =
                normalized.media.mimeType ||
                (localPath.endsWith('.mp4') || localPath.endsWith('.mov')
                  ? 'video/mp4'
                  : 'image/png');
              normalized.media.path = `data:${mimeType};base64,${base64}`;
              if (!normalized.media.metadata) {
                normalized.media.metadata = {};
              }
              normalized.media.metadata!.localPath = localPath;
              normalized.media.mimeType = mimeType;
            } catch (readError) {
              console.warn(
                `⚠️  [SessionHistoryService] Failed to embed live stream snapshot for ${sessionId}/${streamId}:`,
                readError
              );
            }
          }
        }

        result[streamId] = normalized;
      }

      return result;
    } catch (error) {
      console.warn(
        `⚠️  [SessionHistoryService] Failed to load live stream snapshots for session ${sessionId}:`,
        error
      );
      return {};
    }
  }

  /**
   * Load legacy tool executions from tool-use directory (DEPRECATED - kept for old sessions only)
   */
  private async loadLegacyToolExecutions(sessionPath: string): Promise<ToolExecutionRecord[]> {
    const executions: ToolExecutionRecord[] = [];
    const toolUsePath = path.join(sessionPath, 'tool-use');

    if (!fs.existsSync(toolUsePath)) {
      return executions;
    }

    const files = fs
      .readdirSync(toolUsePath)
      .filter(f => f.endsWith('.json'))
      .sort(); // Sort chronologically by filename

    for (const file of files) {
      try {
        const filePath = path.join(toolUsePath, file);
        const content = fs.readFileSync(filePath, 'utf-8');
        const data = JSON.parse(content);

        // Extract timestamp from filename (formats: 2025-10-01T17-37-58Z or 2025-09-30T21-34-12-678Z)
        const timestampMatch = file.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z)/);
        let timestamp: Date;
        if (timestampMatch) {
          // Convert filename format to ISO format
          // 2025-10-01T17-37-58Z -> 2025-10-01T17:37:58Z
          // 2025-09-30T21-34-12-678Z -> 2025-09-30T21:34:12.678Z
          const isoString = timestampMatch[1]
            .replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/, 'T$1:$2:$3.$4Z') // With milliseconds
            .replace(/T(\d{2})-(\d{2})-(\d{2})Z/, 'T$1:$2:$3Z'); // Without milliseconds
          timestamp = new Date(isoString);
        } else {
          timestamp = new Date();
        }

        const rawResponse = data.response ?? {};
        const resultPayload =
          rawResponse && typeof rawResponse === 'object' && 'content' in rawResponse
            ? rawResponse.content
            : rawResponse;
        const metadata = data.metadata || rawResponse?.metadata || rawResponse?._meta;
        const isError =
          typeof rawResponse?.isError === 'boolean' ? rawResponse.isError : Boolean(data.isError);

        executions.push({
          id: file.replace('.json', ''),
          toolName: data.request?.toolName || 'unknown',
          arguments: data.request?.arguments || {},
          result: resultPayload,
          isError,
          timestamp,
          filePath,
          metadata,
          // Store full tool data (request + response) for raw JSON view
          fullToolData: data,
        });
      } catch (error) {
        console.warn(
          `⚠️  [SessionHistoryService] Failed to parse tool execution file ${file}:`,
          error
        );
      }
    }

    return executions;
  }

  /**
   * Load conversation messages from conversation.jsonl
   */
  private async loadConversationMessages(
    sessionPath: string,
    toolExecutions: ToolExecutionRecord[]
  ): Promise<SessionMessage[]> {
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    const messages: SessionMessage[] = [];

    if (fs.existsSync(conversationLogPath)) {
      // Parse conversation.jsonl if it exists
      const content = fs.readFileSync(conversationLogPath, 'utf-8');
      const lines = content
        .trim()
        .split('\n')
        .filter(line => line.trim());

      for (const line of lines) {
        try {
          const entry: ConversationLogEntry = JSON.parse(line);
          // Skip tool entries - they're loaded separately in loadToolExecutions
          if (entry.role === 'tool') {
            continue;
          }
          const message = {
            role: entry.role,
            content: entry.content,
            timestamp: new Date(entry.timestamp),
            toolUseId: entry.metadata?.toolUse,
          };
          messages.push(message);
        } catch (error) {
          console.warn(`⚠️  [SessionHistoryService] Failed to parse conversation log line:`, error);
        }
      }
    }
    // Note: conversation.jsonl not existing is normal for new/empty sessions - no need to log

    if (toolExecutions.length > 0 && messages.length === 0) {
      // Fallback: Reconstruct messages from tool executions
      for (const execution of toolExecutions) {
        // Add a system message for each tool execution
        messages.push({
          role: 'system',
          content: `Tool: ${execution.toolName}`,
          timestamp: execution.timestamp,
          toolUseId: execution.id,
          hidden: true,
        });
      }
    }

    return messages;
  }

  /**
   * Generate a title for the conversation
   */
  private generateTitle(
    messages: SessionMessage[],
    toolExecutions: ToolExecutionRecord[],
    sessionId: string,
    provider?: string
  ): string {
    // Try to get title from first user message
    const firstUserMessage = messages.find(m => m.role === 'user');
    if (firstUserMessage) {
      const askPrefixPattern = /^ask\s+[^,]+,\s*/i;
      const originalContent = firstUserMessage.content?.trim() ?? '';
      const contentWithoutPrefix = originalContent.replace(askPrefixPattern, '').trim();
      const baseContent = contentWithoutPrefix || originalContent;
      const tokens = baseContent.split(/\s+/).filter(token => token.length > 0);
      if (tokens.length > 0) {
        const words = tokens.slice(0, 6);
        const preview = words.join(' ');
        const capitalizedPreview = preview.charAt(0).toUpperCase() + preview.slice(1);
        return tokens.length > 6 ? `${capitalizedPreview}...` : capitalizedPreview;
      }
    }

    // For external MCP sessions with tool executions
    if (provider === 'unknown' && toolExecutions.length > 0) {
      const uniqueTools = [...new Set(toolExecutions.map(t => t.toolName))];
      if (uniqueTools.length === 1) {
        return `External MCP: ${uniqueTools[0]}`;
      } else if (uniqueTools.length <= 3) {
        return `External MCP: ${uniqueTools.join(', ')}`;
      } else {
        return `External MCP: ${uniqueTools.length} tools`;
      }
    }

    // Fallback: Use first tool execution
    if (toolExecutions.length > 0) {
      return `${toolExecutions[0].toolName} session`;
    }

    // Final fallback: Use session ID
    return `Session ${sessionId.split('-').pop()}`;
  }

  /**
   * Load agent name from agents.md file
   */
  private async loadAgentName(sessionPath: string, agentId: string): Promise<string> {
    const agentsMdPath = path.join(sessionPath, 'agents.md');

    if (fs.existsSync(agentsMdPath)) {
      try {
        const content = fs.readFileSync(agentsMdPath, 'utf-8');
        const nameMatch = content.match(/- \*\*Agent Name\*\*: (.+)/);
        if (nameMatch) {
          const extractedName = nameMatch[1].trim();
          if (extractedName && extractedName !== 'N/A' && extractedName !== agentId) {
            return extractedName;
          }
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to read agents.md:`, error);
      }
    }

    const resolvedName = await this.getAgentNameFromConfig(agentId);
    if (resolvedName) {
      return resolvedName;
    }

    // Fallback to agent ID with title case
    return agentId
      .split('-')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  private async getAgentNameFromConfig(agentId: string): Promise<string | null> {
    if (this.agentNameCache.has(agentId)) {
      return this.agentNameCache.get(agentId)!;
    }

    const defaultAgent = AgentManagementService.getDefaultAgentById(agentId);
    if (defaultAgent?.name) {
      this.agentNameCache.set(agentId, defaultAgent.name);
      return defaultAgent.name;
    }

    if (!this.userAgentCacheLoaded) {
      try {
        const storedAgents = await this.storageManager.get<AgentConfig[]>('agents', 'list');
        if (storedAgents) {
          for (const agent of storedAgents) {
            if (agent?.id && agent.name) {
              this.agentNameCache.set(agent.id, agent.name);
            }
          }
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to load agent names from storage:`, error);
      } finally {
        this.userAgentCacheLoaded = true;
      }
    }

    return this.agentNameCache.get(agentId) || null;
  }

  /**
   * Extract provider from conversation.jsonl metadata
   */
  private async extractLLMInfo(sessionPath: string): Promise<ExtractedLLMInfo> {
    const sessionConfig = readSessionConfig(sessionPath);
    const configProfiles = sessionConfig?.profiles;

    if (sessionConfig?.provider && typeof sessionConfig.provider === 'string') {
      const provider = sessionConfig.provider.trim();
      if (provider === 'claude' || provider === 'codex') {
        const model =
          typeof sessionConfig.model === 'string' && sessionConfig.model.trim().length > 0
            ? sessionConfig.model.trim()
            : undefined;
        const agentVersion =
          typeof sessionConfig.agentVersion === 'number' ? sessionConfig.agentVersion : undefined;

        return {
          provider,
          ...(model ? { model } : {}),
          ...(agentVersion ? { agentVersion } : {}),
          ...(configProfiles ? { profiles: configProfiles } : {}),
        };
      }
    }

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

    if (fs.existsSync(conversationLogPath)) {
      try {
        const content = fs.readFileSync(conversationLogPath, 'utf-8');
        const lines = content
          .trim()
          .split('\n')
          .filter(line => line.trim());

        // Check entries for provider/model metadata
        for (const line of lines) {
          try {
            const entry: ConversationLogEntry = JSON.parse(line);
            if (entry.metadata?.provider || entry.metadata?.model) {
              return {
                provider: entry.metadata.provider || 'unknown',
                model: entry.metadata.model,
                ...(configProfiles ? { profiles: configProfiles } : {}),
              };
            }
          } catch (error) {
            // Skip malformed lines
          }
        }
      } catch (error) {
        console.warn(`⚠️  [SessionHistoryService] Failed to extract provider/model:`, error);
      }
    }

    // Fallback to defaults if provider/model metadata not found
    return {
      provider: 'unknown',
      ...(configProfiles ? { profiles: configProfiles } : {}),
    };
  }

  /**
   * Clear conversation cache
   */
  clearCache(): void {
    this.conversationCache.clear();
    this.agentNameCache.clear();
    this.userAgentCacheLoaded = false;
    console.log('🧹 [SessionHistoryService] Cache cleared');
  }

  /**
   * Refresh a specific session conversation
   */
  async refreshSession(agentId: string, sessionId: string): Promise<void> {
    const cacheKey = `${agentId}:${sessionId}`;
    this.conversationCache.delete(cacheKey);
  }

  /**
   * Delete all agent session data from filesystem
   */
  async deleteAllSessions(): Promise<number> {
    if (this.warmSessionManager) {
      try {
        await this.warmSessionManager.resetAllWarmSessions();
      } catch (error) {
        console.warn(
          '⚠️  [SessionHistoryService] Failed to reset warm sessions before deletion:',
          error
        );
      }
    }

    const agentsPath = this.storageManager.getFullFilePath(['agents']);
    let deletedCount = 0;
    let stubCount = 0;

    if (!fs.existsSync(agentsPath)) {
      console.warn(`⚠️  [SessionHistoryService] Agents directory not found: ${agentsPath}`);
      return 0;
    }

    const agents = fs.readdirSync(agentsPath).filter(name => {
      const agentPath = path.join(agentsPath, name);
      return fs.statSync(agentPath).isDirectory();
    });

    for (const agentId of agents) {
      const sessionsPath = this.storageManager.getFullFilePath(['agents', agentId, 'sessions']);

      if (!fs.existsSync(sessionsPath)) {
        continue;
      }

      const sessionDirs = fs.readdirSync(sessionsPath).filter(name => {
        const sessionPath = path.join(sessionsPath, name);
        return fs.statSync(sessionPath).isDirectory();
      });

      for (const sessionDir of sessionDirs) {
        const sessionPath = path.join(sessionsPath, sessionDir);
        try {
          // Delete the session directory recursively
          fs.rmSync(sessionPath, { recursive: true, force: true });
          if (this.isWarmSessionStub(sessionPath)) {
            stubCount++;
          } else {
            deletedCount++;
          }
          console.log(`🗑️  [SessionHistoryService] Deleted session: ${agentId}/${sessionDir}`);
        } catch (error) {
          console.error(
            `❌ [SessionHistoryService] Failed to delete session ${sessionDir}:`,
            error
          );
        }
      }
    }

    // Clear cache after deletion
    this.clearCache();

    const totalRemoved = deletedCount + stubCount;
    console.log(
      `🗑️  [SessionHistoryService] Deleted ${totalRemoved} session folder(s); ${deletedCount} contained conversation data, ${stubCount} were warm-session placeholders`
    );
    return totalRemoved;
  }

  /**
   * Determine whether the folder only contains warm-session scaffolding
   */
  private isWarmSessionStub(sessionPath: string): boolean {
    const warmArtifacts = new Set(['claude.md', 'session-config.json', 'agents.md', 'project']);

    try {
      const entries = fs.readdirSync(sessionPath);
      const hasExtraArtifacts = entries.some(item => !warmArtifacts.has(item));
      if (hasExtraArtifacts) {
        return false;
      }

      const configPath = path.join(sessionPath, 'session-config.json');
      if (!fs.existsSync(configPath)) {
        return true;
      }

      try {
        const raw = fs.readFileSync(configPath, 'utf-8');
        const parsed = JSON.parse(raw) as { model?: unknown };
        const model = parsed?.model;
        if (typeof model === 'string' && model.trim().length > 0) {
          return false;
        }
      } catch {
        return true;
      }

      return true;
    } catch {
      return false;
    }
  }

  /**
   * Log a user interaction to the session's tool executions
   */
  async logUserAction(
    sessionId: string,
    agentId: string,
    action: {
      action: string;
      arguments: Record<string, unknown>;
      description: string | null;
      timestamp: Date;
    }
  ): Promise<void> {
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    // Create a tool execution record for the user action
    const userAction: ToolExecutionRecord = {
      id: `user-action-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      toolName: `user_${action.action}`,
      arguments: action.arguments,
      result: { success: true },
      isError: false,
      timestamp: action.timestamp,
      filePath: '', // Will be set to conversation.jsonl path
      metadata: {
        source: 'user',
        description: action.description,
      },
    };

    // Append to conversation log (where all tool executions are now logged)
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    const logLine = JSON.stringify(userAction) + '\n';

    await fs.promises.appendFile(conversationLogPath, logLine, 'utf-8');

    // Clear cache to force reload on next read
    const cacheKey = `${agentId}:${sessionId}`;
    this.conversationCache.delete(cacheKey);

    console.log(
      `✅ [SessionsService] Logged user action: ${action.action} for session ${sessionId}`
    );
  }

  /**
   * Log a user interaction as a user message (not a tool execution)
   * This creates a right-aligned user message that doesn't trigger LLM response
   */
  async logUserMessage(
    sessionId: string,
    agentId: string,
    message: {
      content: string;
      timestamp: Date;
      metadata?: Record<string, unknown>;
    }
  ): Promise<void> {
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    // Create a user message for the interaction
    const userMessage = {
      role: 'user',
      content: message.content,
      timestamp: message.timestamp,
      metadata: {
        ...message.metadata,
        source: 'user_interaction',
        excludeFromLLM: true, // Flag to prevent LLM from seeing this in context
      },
    };

    // Append to conversation log
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    const logLine = JSON.stringify(userMessage) + '\n';

    await fs.promises.appendFile(conversationLogPath, logLine, 'utf-8');

    // Clear cache to force reload on next read
    const cacheKey = `${agentId}:${sessionId}`;
    this.conversationCache.delete(cacheKey);

    console.log(
      `✅ [SessionsService] Logged user message for session ${sessionId}: ${message.content.substring(0, 50)}...`
    );
  }
}
