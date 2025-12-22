import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

import { AgentConfig, WELL_KNOWN_APP_IDS, type LiveStream } from '@aglit-ai/types';

import { container } from 'tsyringe';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import {
  ProviderIdentifier,
  ProviderInvocationHandle,
  ChatOrchestratorService,
} from '../../../../chat/chat-orchestrator-service';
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

const MAX_ATTACHMENT_BYTES = 100 * 1024; // 100 KB guidance for Codex friendliness
const MAX_ATTACHMENTS = 5;
const CHAT_STREAM_ID_PREFIX = 'chat:';
const CHAT_STREAM_TITLE_FALLBACK = 'Chat';
const CHAT_STREAM_HISTORY_LIMIT = 200;
const CHAT_STREAM_ASSET_DIR = 'terminal-assets';
const CHAT_TITLE_MAX_LENGTH = 140;
const CHAT_TITLE_SEPARATOR = ' ';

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
    return contextAgent && contextAgent.length > 0 ? contextAgent : null;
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

  protected ensureSessionDirectory(agentId: string, sessionId: string): string {
    const sessionPath = this.getSessionPath(agentId, sessionId);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }
    return sessionPath;
  }

  protected assertSessionExists(agentId: string, sessionId: string): string {
    const sessionPath = this.getSessionPath(agentId, sessionId);
    if (!fs.existsSync(sessionPath)) {
      throw new Error(`Session '${sessionId}' for agent '${agentId}' does not exist.`);
    }
    return sessionPath;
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

      const normalized = normalizeInputPath(attachment.path);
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

      if (stats.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(
          `${path.basename(resolvedPath)} is ${formatFileSize(
            stats.size
          )}. Split or summarize files larger than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`
        );
      }

      const buffer = fs.readFileSync(resolvedPath);
      const inferredMime = attachment.mimeType || inferMimeTypeFromPath(resolvedPath);
      const label = attachment.label?.trim() || path.basename(resolvedPath);
      const isBinary = attachment.mimeType
        ? !attachment.mimeType.startsWith('text/')
        : isBinaryFilePath(resolvedPath);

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
        ? `Base64 Data:\n${attachment.base64}`
        : `Contents:\n\n\u0060\u0060\u0060\n${attachment.textContent ?? ''}\n\u0060\u0060\u0060`;
      return `${header}\n${body}`;
    });

    return ['Attachments:', blocks.join('\n\n')];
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
    const logPath = path.join(sessionPath, 'conversation.jsonl');
    const payload = {
      role: entry.role,
      content: entry.content,
      timestamp: new Date().toISOString(),
      metadata: entry.metadata,
    };
    fs.appendFileSync(logPath, JSON.stringify(payload) + '\n', 'utf-8');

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
      (existing?.appName && existing.appName.trim()) || agentName?.trim() || CHAT_STREAM_TITLE_FALLBACK;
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

    const assetPath = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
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
   * Invoke a provider synchronously and capture its response.
   *
   * ⚠️ NOTE: This uses startInvocation directly without registering in activeProviderInvocations.
   * This is intentional for short-lived synchronous invocations that:
   * 1. Capture the response immediately
   * 2. Clean up the handle in the finally block
   *
   * For long-running sessions that need proper tracking, use invokeSession() instead.
   */
  protected async invokeProvider(params: {
    provider: ProviderIdentifier;
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    agentConfig?: AgentConfig | null;
    imageAttachment?: {
      path: string;
      mimeType: string;
    };
  }): Promise<string> {
    // Using startInvocation directly (not invokeSession) because we need to capture stdout
    const requestedModel =
      typeof params.agentConfig?.providerSettings?.chatModel === 'string' &&
      params.agentConfig.providerSettings.chatModel.trim().length > 0
        ? params.agentConfig.providerSettings.chatModel.trim()
        : null;

    const handle = await this.sessionOrchestrator.startInvocation({
      provider: params.provider,
      agentId: params.agentId,
      sessionId: params.sessionId,
      sessionPath: params.sessionPath,
      prompt: params.prompt,
      workingDirectory: params.sessionPath,
      agentConfig: params.agentConfig,
      imageAttachment: params.imageAttachment,
      model: requestedModel,
      // Mark as sub-invocation so it doesn't emit session_stop when exiting.
      // This process runs within the context of the main session and shouldn't
      // affect the main session's lifecycle.
      isSubInvocation: true,
    });

    try {
      const response = await this.captureProviderResponse(handle);
      return response;
    } finally {
      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('[ChatInvocationTool] Failed to cleanup provider invocation:', error);
      }
    }
  }

  private captureProviderResponse(handle: ProviderInvocationHandle): Promise<string> {
    return new Promise((resolve, reject) => {
      let stdoutBuffer = '';
      let lastAssistantMessage = '';

      const processChunk = (chunk: string | Buffer) => {
        stdoutBuffer += chunk.toString();
        let newlineIndex = stdoutBuffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          const latest = this.processProviderLine(line);
          if (latest) {
            lastAssistantMessage = latest;
          }
          newlineIndex = stdoutBuffer.indexOf('\n');
        }
      };

      const handleStdout = (chunk: string | Buffer) => processChunk(chunk);
      const handleStderr = (chunk: string | Buffer) => {
        const message = chunk.toString();
        if (message.trim().length > 0) {
          console.warn('[ChatInvocationTool] provider stderr:', message.trim());
        }
      };

      const detachListeners = () => {
        (handle.stdout as EventEmitter | undefined)?.removeListener('data', handleStdout);
        (handle.stderr as EventEmitter | undefined)?.removeListener('data', handleStderr);
      };

      (handle.stdout as EventEmitter | undefined)?.on('data', handleStdout);
      (handle.stderr as EventEmitter | undefined)?.on('data', handleStderr);

      handle.onError(error => {
        detachListeners();
        reject(error);
      });

      handle.onExit((code, signal) => {
        if (stdoutBuffer.trim().length > 0) {
          const latest = this.processProviderLine(stdoutBuffer);
          if (latest) {
            lastAssistantMessage = latest;
          }
          stdoutBuffer = '';
        }
        detachListeners();

        if (code !== 0) {
          reject(
            new Error(
              `Provider exited with code ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}`
            )
          );
          return;
        }

        if (!lastAssistantMessage) {
          reject(new Error('Provider finished without returning any assistant response.'));
          return;
        }

        resolve(lastAssistantMessage.trim());
      });
    });
  }

  private processProviderLine(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) {
      return null;
    }

    try {
      const parsed = JSON.parse(trimmed);
      const segments = this.extractTextSegments(parsed);
      if (segments.length > 0) {
        return segments.join('\n').trim();
      }
      return null;
    } catch {
      return null;
    }
  }

  private extractTextSegments(payload: any): string[] {
    const segments: string[] = [];
    if (!payload || typeof payload !== 'object') {
      return segments;
    }

    const maybePush = (value?: unknown) => {
      if (typeof value === 'string' && value.trim().length > 0) {
        segments.push(value.trim());
      }
    };

    maybePush(payload.text);
    maybePush(payload.completion);
    maybePush(payload.response);
    maybePush(payload.answer);
    maybePush(payload.delta);
    maybePush(payload.output);
    // Codex stream-json "agent_message" event: payload.message is a string
    maybePush(payload.payload?.message);

    if (Array.isArray(payload.output)) {
      payload.output.forEach((item: any) => {
        if (typeof item === 'string') {
          maybePush(item);
        } else if (item && typeof item === 'object' && 'text' in item) {
          maybePush(item.text);
        }
      });
    }

    if (Array.isArray(payload.content)) {
      payload.content.forEach((entry: any) => {
        if (typeof entry === 'string') {
          maybePush(entry);
        } else if (entry && typeof entry === 'object') {
          if (typeof entry.text === 'string') {
            maybePush(entry.text);
          }
          if (Array.isArray(entry.content)) {
            entry.content.forEach((nested: any) => {
              if (typeof nested === 'string') {
                maybePush(nested);
              } else if (nested && typeof nested.text === 'string') {
                maybePush(nested.text);
              }
            });
          }
        }
      });
    }

    return segments;
  }
}

export { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS };
