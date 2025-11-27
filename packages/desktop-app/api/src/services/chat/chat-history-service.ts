import {
  AgentConfig,
  ConversationLogEntry,
  SessionConversation,
  SessionHistoryQuery,
  SessionHistoryResponse,
  SessionLiveStreamSnapshot,
  SessionMessage,
  SessionMessageAttachment,
  SessionMetadata,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { DefaultAgentService } from '../agent/default-agent-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { PerformanceMetricsService } from '../core/performance-metrics-service';
import { WarmSessionManager } from '../core/warm-session-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const splitConcatenatedJson = (line: string): string[] => {
  if (!line) {
    return [];
  }
  const segments: string[] = [];
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let segmentStart = -1;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (char === '\\') {
      escapeNext = true;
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
        segmentStart = index;
      }
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0 && segmentStart >= 0) {
        segments.push(line.slice(segmentStart, index + 1));
        segmentStart = -1;
      }
    }
  }

  return segments.length > 0 ? segments : [line];
};

type ExtractedLLMInfo = {
  provider: string;
  model?: string;
  agentVersion?: number;
  title?: string | null;
  profiles?: {
    browserProfileId?: string;
    terminalProfileId?: string;
  };
};

interface FileStreamHistoryEntry {
  id: string;
  summary: string;
  operation?: string | null;
  updatedAt: number;
  snapshotText: string;
  snapshotFormat?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Service for scanning filesystem session directories and reconstructing
 * conversation history from tool execution logs and conversation.jsonl files.
 */
@singleton()
export class ChatHistoryService {
  private lastScanTime: Date | null = null;
  private agentNameCache: Map<string, string> = new Map();
  private userAgentCacheLoaded = false;

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject(LiveStreamControllerService) private liveStreamController: LiveStreamControllerService,
    @inject('WarmSessionManager') private warmSessionManager?: WarmSessionManager,
    @inject(PerformanceMetricsService) private performanceMetrics?: PerformanceMetricsService
  ) {}

  /**
   * Get recent conversations across all agents
   */
  async getRecentConversations(query: SessionHistoryQuery = {}): Promise<SessionHistoryResponse> {
    return (
      this.performanceMetrics?.time(
        'ChatHistoryService.getRecentConversations',
        async () => this._getRecentConversationsImpl(query),
        { agentId: query.agentId, limit: query.limit }
      ) ?? this._getRecentConversationsImpl(query)
    );
  }

  private async _getRecentConversationsImpl(
    query: SessionHistoryQuery = {}
  ): Promise<SessionHistoryResponse> {
    const {
      agentId,
      limit = 20,
      sortBy = 'lastActivity',
      sortOrder = 'desc',
      includeMessages = false,
      includeToolExecutions = false,
    } = query;

    // Scan all sessions and deduplicate by session ID using latest activity
    const sessionMetadata = await this.scanAllSessions(agentId);
    const dedupedMetadata = new Map<string, SessionMetadata>();
    for (const metadata of sessionMetadata) {
      const existing = dedupedMetadata.get(metadata.sessionId);
      if (!existing || metadata.lastActivity > existing.lastActivity) {
        dedupedMetadata.set(metadata.sessionId, metadata);
      }
    }

    const orderedMetadata = Array.from(dedupedMetadata.values()).sort((a, b) => {
      const aValue = sortBy === 'startTime' ? a.createdAt : a.lastActivity;
      const bValue = sortBy === 'startTime' ? b.createdAt : b.lastActivity;
      const comparison = aValue.getTime() - bValue.getTime();
      return sortOrder === 'asc' ? comparison : -comparison;
    });

    const conversations: SessionConversation[] = [];
    for (const metadata of orderedMetadata) {
      if (conversations.length >= limit) {
        break;
      }

      try {
        const conversation = await this.reconstructConversation(metadata, {
          includeMessages,
          includeToolExecutions,
        });
        if (conversation) {
          conversations.push(conversation);
        }
      } catch (error) {
        console.warn(
          `⚠️  [SessionHistoryService] Failed to reconstruct conversation for session ${metadata.sessionId}:`,
          error
        );
      }
    }

    this.lastScanTime = new Date();

    return {
      conversations,
      totalCount: dedupedMetadata.size,
      scannedPaths: sessionMetadata.map(s => s.sessionPath),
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
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    if (!fs.existsSync(sessionPath)) {
      console.warn(`⚠️  [SessionHistoryService] Session not found: ${sessionPath}`);
      return null;
    }

    const metadata = await this.parseSessionMetadata(sessionPath, agentId, sessionId);
    const conversation = await this.reconstructConversation(metadata, {
      includeMessages: true,
      includeToolExecutions: true,
    });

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
    const lastModifiedMs = this.getSessionLastModified(sessionPath);
    const inferredLastActivity =
      lastModifiedMs > 0 ? new Date(lastModifiedMs) : new Date(stat.mtimeMs || stat.mtime);

    return {
      sessionId,
      agentId,
      sessionPath,
      createdAt: stat.birthtime,
      lastActivity: inferredLastActivity,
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

    const liveStreamStatePath = path.join(sessionPath, 'live-streams', 'state.json');
    try {
      if (fs.existsSync(liveStreamStatePath)) {
        const liveStreamStat = fs.statSync(liveStreamStatePath);
        lastModified = Math.max(lastModified, liveStreamStat.mtimeMs);
      }
    } catch (_) {
      // Ignore live stream state errors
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
    const { sessionId, agentId, sessionPath, createdAt, hasToolUseData, hasTerminalData } =
      metadata;

    // Extract provider/model/agentVersion early so we can use it for external MCP session detection
    const {
      provider,
      model,
      agentVersion,
      profiles,
      title: titleOverride,
    } = await this.extractLLMInfo(sessionPath);

    // Always load messages for title generation, even if not requested
    const allMessages = await this.loadConversationMessages(sessionPath, []);

    // Load tool executions FIRST so emptiness check sees them
    const allToolExecutions = await this.loadToolExecutions(sessionPath);

    if (
      allMessages.length === 0 &&
      allToolExecutions.length === 0 &&
      !hasToolUseData &&
      !hasTerminalData
    ) {
      return null;
    }

    const toolExecutions = options.includeToolExecutions ? allToolExecutions : [];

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

    // Treat both "unknown" and explicit MCP providers as external MCP
    const isExternalMcpProvider =
      provider === 'unknown' || provider === 'mcp' || provider === 'remote-mcp';

    // For external MCP sessions with tool executions but no messages,
    // add a synthetic message explaining the session
    if (
      options.includeMessages &&
      isExternalMcpProvider &&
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
    const generatedTitle = this.generateTitle(allMessages, toolExecutions, sessionId, provider);
    const title =
      titleOverride && titleOverride.trim().length > 0 ? titleOverride.trim() : generatedTitle;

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
    const isBlankResult = (value: unknown): boolean => {
      if (value === null || typeof value === 'undefined') {
        return true;
      }
      if (typeof value === 'string') {
        return value.trim().length === 0;
      }
      return false;
    };
    const mergeMetadata = (
      base: Record<string, any> | undefined,
      extra: Record<string, any> | null | undefined
    ): Record<string, any> | undefined => {
      if (!extra || typeof extra !== 'object') {
        return base;
      }
      const merged = { ...(base ?? {}) };
      let changed = false;
      Object.entries(extra).forEach(([key, value]) => {
        if (value !== undefined) {
          merged[key] = value;
          changed = true;
        }
      });
      return changed ? merged : base;
    };
    const attachMeta = (
      target: ToolExecutionRecord,
      meta: Record<string, any> | null | undefined
    ): void => {
      if (!meta || typeof meta !== 'object') {
        return;
      }
      const recordWithMeta = target as ToolExecutionRecord & { _meta?: Record<string, any> };
      if (!recordWithMeta._meta) {
        recordWithMeta._meta = { ...meta };
        return;
      }
      if (!recordWithMeta._meta.assetEvent && meta.assetEvent) {
        recordWithMeta._meta = { ...meta, ...recordWithMeta._meta };
      }
    };

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    if (!fs.existsSync(conversationLogPath)) {
      return executions;
    }

    try {
      const content = fs.readFileSync(conversationLogPath, 'utf-8');
      const normalizedLines = this.normalizeConversationLogLines(content);
      const indexById = new Map<string, number>();

      for (const rawLine of normalizedLines) {
        const candidateSegments = splitConcatenatedJson(rawLine.trim());
        for (const segment of candidateSegments) {
          const trimmedSegment = segment.trim();
          if (!trimmedSegment) {
            continue;
          }

          try {
            const entry: ConversationLogEntry = JSON.parse(trimmedSegment);
            if (entry.role !== 'tool') {
              continue;
            }

            const entryMetadata = entry.metadata as Record<string, any> | undefined;
            const approvalStatus = entryMetadata?.approvalStatus as
              | 'pending'
              | 'approved'
              | 'rejected'
              | undefined;
            const provider = (entryMetadata?.provider || '').toLowerCase();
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

            const structuredContent =
              entry.content && typeof entry.content === 'object' && !Array.isArray(entry.content)
                ? (entry.content as Record<string, any>)
                : null;
            if (structuredContent) {
              attachMeta(toolRecord, structuredContent._meta as Record<string, any> | undefined);
              toolRecord.metadata = mergeMetadata(
                toolRecord.metadata as Record<string, any> | undefined,
                structuredContent.metadata as Record<string, any> | undefined
              );
              if (isBlankResult(toolRecord.result) && structuredContent.content !== undefined) {
                toolRecord.result = structuredContent.content;
              }
            }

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

                const responsePayload =
                  parsedToolData && typeof parsedToolData.response === 'object'
                    ? (parsedToolData.response as Record<string, any>)
                    : null;
                if (responsePayload) {
                  attachMeta(toolRecord, responsePayload._meta as Record<string, any> | undefined);
                  toolRecord.metadata = mergeMetadata(
                    toolRecord.metadata as Record<string, any> | undefined,
                    responsePayload.metadata as Record<string, any> | undefined
                  );
                  if (isBlankResult(toolRecord.result) && responsePayload.content !== undefined) {
                    toolRecord.result = responsePayload.content;
                  }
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
              }
            } else {
              executions.push(toolRecord);
              if (executionId) {
                indexById.set(executionId, executions.length - 1);
              }
            }
          } catch (lineError) {
            console.warn(
              `⚠️  [SessionHistoryService] Failed to parse conversation log line:`,
              lineError
            );
          }
        }
      }
    } catch (error) {
      console.warn(`⚠️  [SessionHistoryService] Failed to read conversation.jsonl:`, error);
    }

    verboseLog(
      `📊 [SessionHistoryService] Loaded ${executions.length} tool executions from ${conversationLogPath}`
    );

    return executions;
  }
  private loadLiveStreamSnapshots(
    sessionPath: string,
    agentId: string,
    sessionId: string
  ): Record<string, SessionLiveStreamSnapshot> {
    try {
      // Use LiveStreamControllerService to get in-memory state instead of reading file directly
      // This ensures we get the latest state even if not yet flushed to disk
      const parsed = this.liveStreamController.getStreamState(agentId, sessionId);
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
            entry.streamType === 'terminal' ||
            entry.streamType === 'file' ||
            entry.streamType === 'image' ||
            entry.streamType === 'video'
              ? entry.streamType
              : 'other',
          toolName: typeof entry.toolName === 'string' ? entry.toolName : null,
          status:
            entry.status === 'running' || entry.status === 'ended' || entry.status === 'error'
              ? entry.status
              : 'ended',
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
                  format: typeof media.format === 'string' ? media.format : undefined,
                  metadata:
                    media.metadata && typeof media.metadata === 'object' ? media.metadata : null,
                }
              : {
                  kind: media.kind,
                  path: typeof media.path === 'string' ? media.path : '',
                  mimeType: typeof media.mimeType === 'string' ? media.mimeType : undefined,
                  metadata:
                    media.metadata && typeof media.metadata === 'object' ? media.metadata : null,
                },
        };

        if (normalized.media.kind === 'image' || normalized.media.kind === 'video') {
          if (!normalized.media.path) {
            continue;
          }

          const rawPath = typeof media.path === 'string' ? media.path : '';
          let localPath: string | null =
            typeof media.localPath === 'string' && media.localPath.length > 0
              ? media.localPath
              : null;

          if (!localPath) {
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
            if (!normalized.media.metadata || typeof normalized.media.metadata !== 'object') {
              normalized.media.metadata = {};
            }
            normalized.media.metadata.localPath = localPath;

            const preferredPath = rawPath || localPath;
            if (
              preferredPath &&
              (!normalized.media.path || normalized.media.path.startsWith('data:'))
            ) {
              normalized.media.path = preferredPath;
            }

            if (!normalized.media.mimeType) {
              normalized.media.mimeType =
                localPath.endsWith('.mp4') || localPath.endsWith('.mov')
                  ? 'video/mp4'
                  : 'image/png';
            }
          }
        }

        const historyEntries = normalizeSnapshotFileHistory(entry.fileHistory);
        if (historyEntries.length > 0) {
          normalized.fileHistory = historyEntries;
        }

        result[streamId] = normalized;
      }

      this.mergeFileStreamSnapshots(result, sessionPath);
      return result;
    } catch (error) {
      console.warn(
        `⚠️  [SessionHistoryService] Failed to load live stream snapshots for session ${sessionId}:`,
        error
      );
      return {};
    }
  }

  private mergeFileStreamSnapshots(
    target: Record<string, SessionLiveStreamSnapshot>,
    sessionPath: string
  ): void {
    const candidatePaths = [
      path.join(sessionPath, 'live-streams', 'events.jsonl'),
      path.join(sessionPath, 'live-stream', 'events.jsonl'),
    ];
    const eventsPath = candidatePaths.find(p => fs.existsSync(p));
    if (!eventsPath) {
      return;
    }

    let content = '';
    try {
      content = fs.readFileSync(eventsPath, 'utf-8');
    } catch (error) {
      console.warn('⚠️  [ChatHistoryService] Failed to read live stream events:', error);
      return;
    }

    if (!content.trim()) {
      return;
    }

    const latest = new Map<string, { event: Record<string, any>; timestamp: number }>();
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      let parsed: Record<string, any> | null = null;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed) {
        continue;
      }
      const eventTypeValue =
        typeof parsed.type === 'string' ? parsed.type.toLowerCase().trim() : '';
      if (eventTypeValue !== 'file') {
        continue;
      }
      const streamId = typeof parsed.streamId === 'string' ? parsed.streamId : null;
      if (!streamId) {
        continue;
      }
      const ts = parsed.timestamp;
      const timestamp =
        typeof ts === 'number' ? ts : typeof ts === 'string' ? Date.parse(ts) : Date.now();
      latest.set(streamId, {
        event: parsed,
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
      });
    }

    latest.forEach(({ event, timestamp }, streamId) => {
      if (target[streamId]) {
        return;
      }
      const status =
        event.status === 'running' || event.status === 'ended' || event.status === 'error'
          ? event.status
          : 'ended';
      const mediaPayload = event.media ?? null;
      let snapshotMedia: SessionLiveStreamSnapshot['media'];
      if (mediaPayload && typeof mediaPayload === 'object') {
        if (mediaPayload.kind === 'text') {
          snapshotMedia = {
            kind: 'text',
            text: mediaPayload.text ?? event.frame ?? '',
            format: mediaPayload.format,
            metadata:
              mediaPayload.metadata && typeof mediaPayload.metadata === 'object'
                ? mediaPayload.metadata
                : null,
          };
        } else if (mediaPayload.kind === 'image' || mediaPayload.kind === 'video') {
          snapshotMedia = {
            kind: mediaPayload.kind,
            path: typeof mediaPayload.path === 'string' ? mediaPayload.path : '',
            mimeType: typeof mediaPayload.mimeType === 'string' ? mediaPayload.mimeType : undefined,
            metadata:
              mediaPayload.metadata && typeof mediaPayload.metadata === 'object'
                ? mediaPayload.metadata
                : null,
          };
        } else {
          snapshotMedia = {
            kind: 'text',
            text: event.frame ?? '',
            format: 'plain',
            metadata: null,
          };
        }
      } else {
        snapshotMedia = {
          kind: 'text',
          text: event.frame ?? '',
          format: 'plain',
          metadata: null,
        };
      }

      target[streamId] = {
        streamId,
        streamType: 'file',
        status,
        updatedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined,
        media: snapshotMedia,
      };
    });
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
          const attachmentMetadata = entry.metadata?.attachments;
          const attachments: SessionMessageAttachment[] = [];
          if (Array.isArray(attachmentMetadata) && attachmentMetadata.length > 0) {
            attachmentMetadata.forEach(raw => {
              if (!raw || typeof raw !== 'object') {
                return;
              }
              const record = raw as Record<string, any>;
              const name =
                typeof record.name === 'string' && record.name.trim().length > 0
                  ? record.name.trim()
                  : 'attachment';
              const sessionAssetUri =
                typeof record.sessionAssetUri === 'string' &&
                record.sessionAssetUri.trim().length > 0
                  ? record.sessionAssetUri.trim()
                  : undefined;
              const relativePath =
                typeof record.path === 'string' && record.path.trim().length > 0
                  ? record.path.trim()
                  : typeof record.relativePath === 'string' && record.relativePath.trim().length > 0
                    ? record.relativePath.trim()
                    : undefined;
              if (!sessionAssetUri && !relativePath) {
                return;
              }
              const mimeType =
                typeof record.mimeType === 'string' && record.mimeType.trim().length > 0
                  ? record.mimeType.trim()
                  : undefined;
              const size =
                typeof record.size === 'number' && Number.isFinite(record.size)
                  ? record.size
                  : undefined;
              attachments.push({
                name,
                mimeType,
                size,
                sessionAssetUri,
                relativePath,
              });
            });
          }
          const message: SessionMessage = {
            role: entry.role,
            content: entry.content,
            timestamp: new Date(entry.timestamp),
            toolUseId: entry.metadata?.toolUse,
          };
          if (attachments.length > 0) {
            message.attachments = attachments;
          }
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
   * Normalize conversation log content to tolerate legacy entries that embedded literal
   * `\n{"role"...` separators instead of actual newline characters between JSON objects.
   */
  private normalizeConversationLogLines(rawContent: string): string[] {
    if (!rawContent) {
      return [];
    }

    const rawLines = rawContent.split(/\r?\n/);
    const normalizedLines: string[] = [];

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        continue;
      }

      if (trimmed.includes('\\n{"role"')) {
        const fragments = trimmed
          .split(/\\n(?={"role")/g)
          .map(fragment => fragment.trim())
          .filter(fragment => fragment.length > 0);
        normalizedLines.push(...fragments);
      } else {
        normalizedLines.push(trimmed);
      }
    }

    return normalizedLines;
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

    const defaultAgent = DefaultAgentService.getAgentById(agentId);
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
    const configTitle =
      typeof sessionConfig?.title === 'string' && sessionConfig.title.trim().length > 0
        ? sessionConfig.title.trim()
        : null;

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
          ...(configTitle ? { title: configTitle } : {}),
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
                ...(configTitle ? { title: configTitle } : {}),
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
    this.agentNameCache.clear();
    this.userAgentCacheLoaded = false;
    verboseLog('🧹 [SessionHistoryService] Cache cleared');
  }

  /**
   * Refresh a specific session conversation
   */
  async refreshSession(agentId: string, sessionId: string): Promise<void> {
    // No-op now that sessions are read directly from disk
    verboseLog('ℹ️ [SessionHistoryService] refreshSession no longer caches results', {
      agentId,
      sessionId,
    });
  }

  /**
   * Delete a specific session for an agent
   */
  async deleteSession(agentId: string, sessionId: string): Promise<{ deleted: boolean }> {
    if (!agentId || !sessionId) {
      throw new Error('agentId and sessionId are required to delete a session');
    }

    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    if (!fs.existsSync(sessionPath)) {
      verboseLog(`ℹ️  [SessionHistoryService] Session not found for deletion: ${sessionPath}`);
      return { deleted: false };
    }

    try {
      fs.rmSync(sessionPath, { recursive: true, force: true });
      this.clearCache();
      verboseLog(`🗑️  [SessionHistoryService] Deleted session: ${agentId}/${sessionId}`);
      return { deleted: true };
    } catch (error) {
      console.error(
        `❌ [SessionHistoryService] Failed to delete session ${agentId}/${sessionId}:`,
        error
      );
      return { deleted: false };
    }
  }

  /**
   * Update the display title for a session by persisting it to session-config.json
   */
  async updateSessionTitle(agentId: string, sessionId: string, title: string): Promise<string> {
    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (!trimmedTitle) {
      throw new Error('Title must be a non-empty string');
    }

    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    if (!fs.existsSync(sessionPath)) {
      throw new Error(`Session not found: ${agentId}/${sessionId}`);
    }

    const now = new Date().toISOString();
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch {
      // Ignore parse errors and start fresh
      config = {};
    }

    config.title = trimmedTitle;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
    this.clearCache();
    verboseLog(`✏️  [SessionHistoryService] Updated session title for ${agentId}/${sessionId}`);
    return trimmedTitle;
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
          verboseLog(`🗑️  [SessionHistoryService] Deleted session: ${agentId}/${sessionDir}`);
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
    verboseLog(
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
   * Ensure a local session directory + conversation.jsonl exist.
   * Used when external MCP servers send logUserAction/logUserMessage
   * before a session was created locally.
   */
  async ensureSessionExists(agentId: string, sessionId: string): Promise<void> {
    const sessionPath = this.storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
    ]);

    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    if (!fs.existsSync(conversationLogPath)) {
      await fs.promises.writeFile(conversationLogPath, '', 'utf-8');
    }
  }

  /**
   * Log a user interaction to the session's tool executions.
   * Writes a ConversationLogEntry with role="tool" so ChatHistoryService
   * can reconstruct it in toolExecutions.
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

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

    const entry: ConversationLogEntry = {
      role: 'tool',
      tool_use_id: `user-action-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      tool_name: `user_${action.action}`,
      arguments: action.arguments,
      // content is typed as string | object; we keep it simple and safe
      content: action.description ?? `User action ${action.action} executed successfully`,
      is_error: false,
      timestamp: action.timestamp.toISOString(),
      // Only use allowed metadata keys from ConversationLogEntry['metadata']
      metadata: {
        provider: 'mcp',
        mode: 'user_action',
        agentId,
        sessionId,
      },
    };

    const logLine = JSON.stringify(entry) + '\n';
    await fs.promises.appendFile(conversationLogPath, logLine, 'utf-8');

    verboseLog(
      `✅ [ChatHistoryService] Logged user action: ${action.action} for session ${sessionId}`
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

    verboseLog(
      `✅ [ChatHistoryService] Logged user message for session ${sessionId}: ${message.content.substring(
        0,
        50
      )}...`
    );
  }
}

export interface SessionConfigProfiles {
  browserProfileId?: string;
  terminalProfileId?: string;
}

export interface SessionConfigPayload {
  provider?: string;
  model?: string | null;
  agentVersion?: number | string | null;
  createdAt?: string;
  updatedAt?: string;
  prewarmed?: boolean;
  title?: string | null;
  profiles?: SessionConfigProfiles;
  context?: string | null;
  [key: string]: any;
}

const SESSION_CONFIG_FILENAME = 'session-config.json';

export async function updateSessionProfiles(
  sessionPath: string,
  updates: SessionConfigProfiles
): Promise<void> {
  if (!sessionPath) {
    return;
  }

  const { browserProfileId, terminalProfileId } = updates;
  if (!browserProfileId && !terminalProfileId) {
    return;
  }

  try {
    const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
    let config: SessionConfigPayload = {};

    try {
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      config = JSON.parse(raw) as SessionConfigPayload;
    } catch (error) {
      // Create initial config structure if missing or malformed
      config = {};
      const timestamp = new Date().toISOString();
      config.createdAt = timestamp;
      config.provider = config.provider || 'unknown';
    }

    const nextProfiles: SessionConfigProfiles = {
      ...(config.profiles || {}),
    };

    let changed = false;
    if (browserProfileId && nextProfiles.browserProfileId !== browserProfileId) {
      nextProfiles.browserProfileId = browserProfileId;
      changed = true;
    }
    if (terminalProfileId && nextProfiles.terminalProfileId !== terminalProfileId) {
      nextProfiles.terminalProfileId = terminalProfileId;
      changed = true;
    }

    if (!changed) {
      return;
    }

    const now = new Date().toISOString();
    config.profiles = nextProfiles;
    config.updatedAt = now;
    if (!config.createdAt) {
      config.createdAt = now;
    }

    await fs.promises.mkdir(sessionPath, { recursive: true });
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to update session profiles:', error);
  }
}

export function appendSessionContext(
  basePrompt: string | null | undefined,
  context: string | null | undefined
): string | undefined {
  const trimmedContext = typeof context === 'string' ? context.trim() : '';
  if (!trimmedContext) {
    return basePrompt === undefined ? undefined : (basePrompt ?? undefined);
  }

  const contextBlock = `Session Context:\n${trimmedContext}`;

  if (!basePrompt || basePrompt.trim().length === 0) {
    return contextBlock;
  }

  return `${basePrompt}\n\n${contextBlock}`;
}

export function readSessionConfig(sessionPath: string): SessionConfigPayload | null {
  const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
  try {
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    return JSON.parse(raw) as SessionConfigPayload;
  } catch (error) {
    console.warn('⚠️ [SessionConfig] Failed to read session config:', error);
    return null;
  }
}

const normalizeSnapshotFileHistory = (value: unknown): FileStreamHistoryEntry[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const entries: FileStreamHistoryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id =
      typeof record.id === 'string' && record.id.trim().length > 0 ? record.id.trim() : null;
    const summary =
      typeof record.summary === 'string' && record.summary.trim().length > 0
        ? record.summary.trim()
        : null;
    const snapshotText = typeof record.snapshotText === 'string' ? record.snapshotText : null;
    if (!id || !summary || snapshotText === null) {
      continue;
    }
    entries.push({
      id,
      summary,
      operation:
        typeof record.operation === 'string' && record.operation.trim().length > 0
          ? record.operation.trim()
          : null,
      updatedAt:
        typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
          ? (record.updatedAt as number)
          : Date.now(),
      snapshotText,
      snapshotFormat: typeof record.snapshotFormat === 'string' ? record.snapshotFormat : null,
      diffText: typeof record.diffText === 'string' ? (record.diffText as string) : null,
      diffFormat: typeof record.diffFormat === 'string' ? (record.diffFormat as string) : null,
      metadata:
        record.metadata && typeof record.metadata === 'object'
          ? (record.metadata as Record<string, unknown>)
          : null,
    });
    if (entries.length >= 50) {
      break;
    }
  }
  return entries;
};
