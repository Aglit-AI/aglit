import * as fs from 'fs';
import * as path from 'path';

import { AgentConfig, WELL_KNOWN_APP_IDS, type LiveStream, type Provider } from '@aglit-ai/types';

import { container } from 'tsyringe';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import {
  ProviderIdentifier,
  ChatOrchestratorService,
} from '../../../../chat/chat-orchestrator-service';
import {
  appendSessionTimelineEntry,
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from '../../../../chat/session-timeline-log';
import { PathManager } from '../../../../../utils/path-manager';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import {
  formatFileSize,
  inferMimeTypeFromPath,
  isBinaryFilePath,
  normalizeInputPath,
} from '../../file/file-tool-service';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { formatConversationHistory, loadConversationHistory } from './chat-history-service';
import { ROOT_AGENT_ID } from '../../../../agent/system/root-agent';

export interface AttachmentArg {
  path: string;
  label?: string;
  mimeType?: string;
}

export interface ProcessedAttachment {
  label: string;
  originalPath: string;
  resolvedPath: string;
  size: number;
  sizeLabel: string;
  mimeType?: string;
  isBinary: boolean;
  textContent?: string;
  base64?: string;
}

const MAX_TEXT_ATTACHMENT_BYTES = 100 * 1024; // Keep inline text attachments prompt-friendly.
const MAX_BINARY_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = MAX_TEXT_ATTACHMENT_BYTES;
const MAX_ATTACHMENTS = 5;
const CHAT_STREAM_ID_PREFIX = 'chat:';
const CHAT_STREAM_TITLE_FALLBACK = 'Chat';
const CHAT_STREAM_HISTORY_LIMIT = 200;
const CHAT_STREAM_ASSET_DIR = 'terminal-assets';
const CHAT_TITLE_MAX_LENGTH = 140;
const CHAT_TITLE_SEPARATOR = ' ';

const decodeSessionAssetPathSegment = (value: string): string => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw new Error('Attachment session asset path contains invalid URL encoding.');
  }
  if (!decoded || decoded === '.' || decoded === '..' || /[\\/\0]/.test(decoded)) {
    throw new Error('Attachment session asset path contains an invalid segment.');
  }
  return decoded;
};

export const resolveChatAttachmentInputPath = (inputPath: string): string => {
  const trimmed = inputPath.trim();
  const match = trimmed.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) {
    return normalizeInputPath(inputPath);
  }

  const scope = decodeSessionAssetPathSegment(match[1]);
  const sessionId = decodeSessionAssetPathSegment(match[2]);
  const relativeSegments = match[3].split('/').map(decodeSessionAssetPathSegment);
  const userDataPath = PathManager.getUserDataPath();
  const sessionPath =
    scope === 'sessions'
      ? path.join(userDataPath, 'sessions', sessionId)
      : path.join(userDataPath, 'agents', scope, 'sessions', sessionId);
  const resolvedSessionPath = path.resolve(sessionPath);
  const resolvedPath = path.resolve(resolvedSessionPath, ...relativeSegments);
  if (!resolvedPath.startsWith(`${resolvedSessionPath}${path.sep}`)) {
    throw new Error('Attachment session asset path escapes its session scope.');
  }
  return resolvedPath;
};

export abstract class ChatInvocationTool extends BaseTool {
  constructor(
    protected readonly agentService: AgentManagementService,
    protected readonly sessionManager: SessionManager,
    protected readonly sessionOrchestrator: ChatOrchestratorService
  ) {
    super();
  }

  protected resolveAgentId(argAgentId: unknown, context?: ToolExecutionContext): string | null {
    const explicit = typeof argAgentId === 'string' ? argAgentId.trim() : '';
    if (explicit) {
      return explicit;
    }
    const contextAgent = context?.agentId?.trim();
    if (contextAgent && contextAgent.length > 0) {
      return contextAgent;
    }
    return ROOT_AGENT_ID;
  }

  protected resolveSessionId(argSessionId: unknown, context?: ToolExecutionContext): string | null {
    const explicit = typeof argSessionId === 'string' ? argSessionId.trim() : '';
    if (explicit) {
      return explicit;
    }
    const contextSession = context?.sessionId?.trim();
    return contextSession && contextSession.length > 0 ? contextSession : null;
  }

  protected generateSessionId(): string {
    const entropy = Math.random().toString(36).slice(2, 10);
    return `chat-${Date.now().toString(36)}-${entropy}`;
  }

  protected getSessionPath(agentId: string, sessionId: string): string {
    return path.join(PathManager.getUserDataPath(), 'agents', agentId, 'sessions', sessionId);
  }

  protected resolveExistingSession(
    agentId: string,
    sessionId: string
  ): { agentId: string; sessionPath: string } | null {
    const directSessionPath = this.getSessionPath(agentId, sessionId);
    const legacySessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
    if (fs.existsSync(legacySessionPath)) {
      if (!fs.existsSync(directSessionPath) || !hasSessionTimelineEntries(directSessionPath)) {
        return { agentId, sessionPath: legacySessionPath };
      }
    }
    if (fs.existsSync(directSessionPath)) {
      return { agentId, sessionPath: directSessionPath };
    }
    if (fs.existsSync(legacySessionPath)) {
      return { agentId, sessionPath: legacySessionPath };
    }
    const agentsRoot = path.join(PathManager.getUserDataPath(), 'agents');
    try {
      const matchingAgentId = fs.readdirSync(agentsRoot, { withFileTypes: true }).find(entry => {
        if (!entry.isDirectory() || entry.name === agentId) {
          return false;
        }
        return fs.existsSync(path.join(agentsRoot, entry.name, 'sessions', sessionId));
      })?.name;
      if (matchingAgentId) {
        return {
          agentId: matchingAgentId,
          sessionPath: path.join(agentsRoot, matchingAgentId, 'sessions', sessionId),
        };
      }
    } catch {
      // Fall through to the standard not-found behavior.
    }
    return null;
  }

  protected ensureSessionDirectory(agentId: string, sessionId: string): string {
    const sessionPath = this.getSessionPath(agentId, sessionId);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }
    return sessionPath;
  }

  protected assertSessionExists(agentId: string, sessionId: string): string {
    const resolved = this.resolveExistingSession(agentId, sessionId);
    if (!resolved) {
      throw new Error(`Session '${sessionId}' for agent '${agentId}' does not exist.`);
    }
    return resolved.sessionPath;
  }

  protected async processAttachments(
    attachments: AttachmentArg[] | undefined,
    sessionPath: string
  ): Promise<ProcessedAttachment[]> {
    if (!attachments || attachments.length === 0) {
      return [];
    }

    if (attachments.length > MAX_ATTACHMENTS) {
      throw new Error(`A maximum of ${MAX_ATTACHMENTS} attachments are allowed.`);
    }

    const results: ProcessedAttachment[] = [];
    for (const attachment of attachments) {
      if (!attachment || typeof attachment.path !== 'string') {
        throw new Error('Each attachment must include a valid path.');
      }

      const normalized = resolveChatAttachmentInputPath(attachment.path);
      const resolvedPath = path.isAbsolute(normalized)
        ? normalized
        : path.resolve(sessionPath, normalized);

      if (!fs.existsSync(resolvedPath)) {
        throw new Error(`Attachment not found: ${attachment.path}`);
      }

      const stats = fs.statSync(resolvedPath);
      if (!stats.isFile()) {
        throw new Error(`Attachment is not a file: ${attachment.path}`);
      }

      const inferredMime = attachment.mimeType || inferMimeTypeFromPath(resolvedPath);
      const label = attachment.label?.trim() || path.basename(resolvedPath);
      const isBinary = attachment.mimeType
        ? !attachment.mimeType.startsWith('text/')
        : isBinaryFilePath(resolvedPath);
      const maxBytes = isBinary ? MAX_BINARY_ATTACHMENT_BYTES : MAX_TEXT_ATTACHMENT_BYTES;
      if (stats.size > maxBytes) {
        throw new Error(
          `${path.basename(resolvedPath)} is ${formatFileSize(
            stats.size
          )}. Split or summarize files larger than ${formatFileSize(maxBytes)}.`
        );
      }

      const buffer = fs.readFileSync(resolvedPath);

      const processed: ProcessedAttachment = {
        label,
        originalPath: attachment.path,
        resolvedPath,
        size: stats.size,
        sizeLabel: formatFileSize(stats.size),
        mimeType: inferredMime,
        isBinary,
      };

      if (isBinary) {
        processed.base64 = buffer.toString('base64');
      } else {
        processed.textContent = buffer.toString('utf8');
      }

      results.push(processed);
    }

    return results;
  }

  protected buildAttachmentSection(attachments: ProcessedAttachment[]): string[] {
    if (attachments.length === 0) {
      return [];
    }

    const blocks = attachments.map((attachment, index) => {
      const header = `Attachment ${index + 1}: ${attachment.label} (${attachment.mimeType ?? 'unknown type'}, ${attachment.sizeLabel})`;
      const body = attachment.isBinary
        ? [
            `Local file path: ${attachment.resolvedPath}`,
            'Use the attachment file directly; do not rely on an inline base64 copy.',
          ].join('\n')
        : `Contents:\n\n\u0060\u0060\u0060\n${attachment.textContent ?? ''}\n\u0060\u0060\u0060`;
      return `${header}\n${body}`;
    });

    return ['Attachments:', blocks.join('\n\n')];
  }

  protected getFirstImageAttachment(
    attachments: ProcessedAttachment[]
  ): { path: string; mimeType: string } | undefined {
    const imageAttachment = attachments.find(
      attachment =>
        attachment.isBinary &&
        typeof attachment.mimeType === 'string' &&
        attachment.mimeType.toLowerCase().startsWith('image/')
    );
    if (!imageAttachment?.mimeType) {
      return undefined;
    }
    return {
      path: imageAttachment.resolvedPath,
      mimeType: imageAttachment.mimeType,
    };
  }

  protected buildAttachmentMetadata(attachments: ProcessedAttachment[]): Record<string, unknown>[] {
    return attachments.map(attachment => ({
      name: attachment.label,
      path: attachment.originalPath,
      size: attachment.size,
      mimeType: attachment.mimeType,
    }));
  }

  protected appendConversationEntry(
    sessionPath: string,
    entry: {
      role: 'user' | 'assistant' | 'system' | 'tool';
      content: string;
      metadata?: Record<string, unknown>;
    },
    streamContext?: {
      agentId?: string;
      sessionId?: string;
      agentName?: string;
      windowTitle?: string;
    }
  ): void {
    const payload = {
      role: entry.role,
      content: entry.content,
      timestamp: new Date().toISOString(),
      metadata: entry.metadata,
    };
    appendSessionTimelineEntry(sessionPath, payload);

    if (streamContext?.agentId && streamContext?.sessionId) {
      void this.publishChatStreamSnapshot({
        sessionPath,
        agentId: streamContext.agentId,
        sessionId: streamContext.sessionId,
        agentName: streamContext.agentName,
        windowTitle: streamContext.windowTitle,
      });
    }
  }

  private normalizeChatTitle(rawTitle: string | null | undefined): string {
    if (!rawTitle) {
      return CHAT_STREAM_TITLE_FALLBACK;
    }
    const compact = rawTitle.replace(/\s+/g, CHAT_TITLE_SEPARATOR).trim();
    if (!compact) {
      return CHAT_STREAM_TITLE_FALLBACK;
    }
    if (compact.length <= CHAT_TITLE_MAX_LENGTH) {
      return compact;
    }
    return `${compact.slice(0, CHAT_TITLE_MAX_LENGTH - 3)}...`;
  }

  private getLiveStreamController(): LiveStreamControllerService | null {
    try {
      return container.resolve(LiveStreamControllerService);
    } catch (error) {
      console.warn('[ChatInvocationTool] Unable to resolve LiveStreamControllerService:', error);
      return null;
    }
  }

  private async publishChatStreamSnapshot(params: {
    sessionPath: string;
    agentId: string;
    sessionId: string;
    agentName?: string;
    windowTitle?: string;
  }): Promise<void> {
    const liveStreamController = this.getLiveStreamController();
    if (!liveStreamController) {
      return;
    }

    const { sessionPath, agentId, sessionId, agentName, windowTitle } = params;
    const streamId = `${CHAT_STREAM_ID_PREFIX}${sessionId}`;
    const existing = liveStreamController.getStreamState(agentId, sessionId)[streamId] as
      | LiveStream
      | undefined;
    const resolvedAppName =
      (existing?.appName && existing.appName.trim()) ||
      agentName?.trim() ||
      CHAT_STREAM_TITLE_FALLBACK;
    const resolvedWindowName = this.normalizeChatTitle(existing?.windowName || windowTitle);

    const history = loadConversationHistory({
      agentId,
      sessionId,
      limit: CHAT_STREAM_HISTORY_LIMIT,
    });
    const transcript = formatConversationHistory(history);
    if (!transcript.trim()) {
      return;
    }

    const timestamp = Date.now();
    const assetDir = path.join(sessionPath, CHAT_STREAM_ASSET_DIR);
    fs.mkdirSync(assetDir, { recursive: true });
    const fileName = `chat-${timestamp}.ansi`;
    const absolutePath = path.join(assetDir, fileName);
    fs.writeFileSync(absolutePath, `${transcript}\n`, 'utf-8');

    const assetPath = `/session-assets/sessions/${encodeURIComponent(
      sessionId
    )}/${CHAT_STREAM_ASSET_DIR}/${encodeURIComponent(fileName)}`;

    await liveStreamController.publishEvent(agentId, sessionId, {
      streamId,
      sessionId,
      agentId,
      appId: WELL_KNOWN_APP_IDS.CHAT,
      appName: resolvedAppName,
      windowId: sessionId,
      windowName: resolvedWindowName,
      type: 'terminal',
      status: 'running',
      timestamp,
      frames: [
        {
          type: 'terminal',
          path: assetPath,
          format: 'ansi',
          timestamp,
        },
      ],
    });
  }

  /**
   * Invoke a provider and capture its response using the standard path.
   * Uses invokeSession() which goes through provider-request-handler.ts,
   * then reads the response from the session timeline.
   */
  protected async invokeProvider(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    provider: Provider;
    agentConfig?: AgentConfig | null;
    imageAttachment?: {
      path: string;
      mimeType: string;
    };
  }): Promise<string> {
    const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');

    const success = await invokeSession({
      agentId: params.agentId,
      sessionId: params.sessionId,
      query: params.prompt,
      provider: params.provider,
      model: params.agentConfig?.providerSettings?.chatModel ?? null,
      suppressUserMessageLog: true,
      recordUserMessage: false,
      imageAttachment: params.imageAttachment,
      isSubInvocation: true,
    });

    if (!success) {
      throw new Error('Provider invocation failed');
    }

    // Read the last assistant message from the session timeline.
    // Allow a short grace window for async log flushes after stream completion.
    const responsePollTimeoutMs = 5000;
    const responsePollIntervalMs = 200;
    const pollStart = Date.now();

    while (Date.now() - pollStart <= responsePollTimeoutMs) {
      const history = loadConversationHistory({
        agentId: params.agentId,
        sessionId: params.sessionId,
        limit: 50,
      });

      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].role === 'assistant' && history[i].content.trim()) {
          return history[i].content;
        }
      }

      const timelineEntries = readRecentSessionTimelineEntries(params.sessionPath, {
        limit: 50,
        newestFirst: true,
        predicate: entry => entry.tool_name === 'p1_system',
      });
      for (const entry of timelineEntries) {
        if (entry.tool_name !== 'p1_system') {
          continue;
        }

        const args =
          entry.arguments && typeof entry.arguments === 'object'
            ? (entry.arguments as Record<string, unknown>)
            : null;
        if (!args || args.action !== 'respond_to_user') {
          continue;
        }

        const finalMessage =
          typeof args.finalMessage === 'string'
            ? args.finalMessage.trim()
            : typeof args.summary === 'string'
              ? args.summary.trim()
              : '';
        if (finalMessage) {
          return finalMessage;
        }
      }

      if (Date.now() - pollStart >= responsePollTimeoutMs) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, responsePollIntervalMs));
    }

    throw new Error(
      `Provider finished without returning any assistant response. sessionId=${params.sessionId} provider=${params.provider}`
    );
  }
}

export { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS };
