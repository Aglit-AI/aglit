import * as fs from 'fs';
import * as path from 'path';

import { AgentConfig, CallToolResult, P1ChatInput, Provider } from '@aglit-ai/types';

// Extract variant types from discriminated union
type SendMessageInput = Extract<P1ChatInput, { action: 'send_message' }>;
type ViewInput = Extract<P1ChatInput, { action: 'view' }>;

// All valid actions handled by ChatTool
// Note: get_config, update_config, publish, unpublish are routed at SystemToolsProvider level
type ChatAction =
  | 'send_message'
  | 'queue_message'
  | 'view'
  | 'list'
  | 'get'
  | 'search'
  | 'rename'
  | 'delete'
  | 'delete_all'
  | 'refresh'
  | 'errors'
  | 'set_agent_mode'
  | 'set_voice_mode';

// History actions delegated to ChatHistoryTool
type HistoryAction =
  | 'list'
  | 'get'
  | 'search'
  | 'rename'
  | 'delete'
  | 'delete_all'
  | 'refresh'
  | 'errors';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

import { container } from 'tsyringe';
import { ChatHistoryTool } from './chat-history-tool';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import {
  ChatOrchestratorService,
  invokeSession,
  setSessionAutoApproveTools,
} from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { inferMimeTypeFromPath } from '../../file/file-tool-service';
import {
  updateSessionAgentMode,
  updateSessionVoiceMode,
} from '../../../../chat/chat-history-service';
import { SystemSettingsService } from '../../../../system-settings-service';
import { PathManager } from '../../../../../utils/path-manager';
import { loadConversationHistory, formatConversationHistory } from './chat-history-service';

/**
 * Unified tool for chat management
 * Actions: send_message, view, list, get, search, rename, delete, delete_all, refresh, errors
 */
export class ChatTool extends ChatInvocationTool {
  private chatHistoryTool: ChatHistoryTool;

  constructor(
    agentService: AgentManagementService,
    sessionManager: SessionManager,
    sessionOrchestrator: ChatOrchestratorService,
    chatHistoryTool: ChatHistoryTool
  ) {
    super(agentService, sessionManager, sessionOrchestrator);
    this.chatHistoryTool = chatHistoryTool;
  }

  get id(): string {
    return 'p1_chat';
  }

  get name(): string {
    return 'p1_chat';
  }

  get displayName(): string {
    return 'Chat';
  }

  get description(): string {
    return 'Unified chat management. Actions: send_message (creates new session or continues existing), view (inspect session), set_agent_mode (toggle auto-approve), list/get/search/rename/delete/delete_all/refresh/errors (history operations).';
  }

  get shortDescription(): string {
    return 'Unified chat management';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  get autoExecute(): string[] {
    return ['view'];
  }

  async execute(args: P1ChatInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = (args as any).action as ChatAction | undefined;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: send_message, view, list, get, search, rename, delete, delete_all, refresh, errors.'
      );
    }

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      // Direct actions
      case 'send_message':
        return this.sendMessage(args as SendMessageInput, context);
      case 'queue_message':
        return this.queueMessage(args as { session_id?: string; message?: string }, context);
      case 'view':
        return this.viewChat(args as ViewInput, context);
      case 'set_agent_mode':
        return this.setAgentMode(
          args as { sessionId?: string; autoApproveTools?: boolean },
          context
        );
      case 'set_voice_mode':
        return this.setVoiceMode(
          args as { sessionId?: string; agentId?: string; voiceMode?: boolean },
          context
        );

      // History actions delegated to ChatHistoryTool
      case 'list':
      case 'get':
      case 'search':
      case 'rename':
      case 'delete':
      case 'delete_all':
      case 'refresh':
      case 'errors':
        return this.chatHistoryTool.execute(args as Record<string, any>, context);

      default:
        // TypeScript will error here if any ChatAction is not handled
        return assertNever(action);
    }
  }

  /**
   * Queue a message to be injected into the next tool response as x_aglit_user_msg
   */
  private async queueMessage(
    args: { session_id?: string; message?: string },
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const message = args.message?.trim();
    if (!message) {
      return this.createErrorResult('message is required for queue_message action.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('session_id is required for queue_message action.');
    }

    try {
      const pendingMessageService = container.resolve(PendingUserMessageService);
      pendingMessageService.queue(sessionId, message);

      return {
        content: [
          {
            type: 'text',
            text: `Message queued for session ${sessionId}. It will be injected into the next tool response.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          action: 'queue_message',
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to queue message: ${errorMsg}`);
    }
  }

  /**
   * Send a message - creates new session if no session_id, or sends follow-up if session exists
   */
  private async sendMessage(
    args: SendMessageInput,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const message = args.message?.trim();
    if (!message) {
      return this.createErrorResult('message is required for send_message action.');
    }

    const agentId = this.resolveAgentId(args.agent_id, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required.');
    }

    const agentConfig = await this.agentService.getAgent(agentId);
    if (!agentConfig) {
      return this.createErrorResult(`Agent '${agentId}' is not registered.`);
    }

    const provider =
      (args.provider as Provider | undefined) ||
      (agentConfig.providerSettings?.chatProvider as Provider | undefined);
    if (!provider) {
      return this.createErrorResult('No chat provider configured.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);

    // Hidden mode: sessionId='hidden' means no session directory, just invoke and return
    if (sessionId === 'hidden') {
      return this.invokeHidden(args, agentId, agentConfig, provider);
    }

    // If session_id exists, this is a follow-up; otherwise create new session
    if (sessionId) {
      return this.sendFollowUp(args, agentId, sessionId, agentConfig, provider, context);
    } else {
      const awaitResponse = (args as any).await_response === true;
      return this.createChat(args, agentId, agentConfig, provider, context, awaitResponse);
    }
  }

  /**
   * Create a new chat session
   * @param awaitResponse - If true, wait for the LLM response instead of fire-and-forget
   */
  private async createChat(
    args: SendMessageInput,
    agentId: string,
    agentConfig: AgentConfig,
    provider: Provider,
    context?: ToolExecutionContext,
    awaitResponse: boolean = false
  ): Promise<CallToolResult> {
    const message = args.message.trim();
    const sessionContextValue = typeof args.context === 'string' ? args.context.trim() : '';
    const normalizedSessionContext = sessionContextValue.length > 0 ? sessionContextValue : null;

    const { sessionId, sessionPath } = await this.createNewSession(agentId, agentConfig);

    const visionProviderForSession =
      agentConfig.providerSettings?.visionProvider ??
      agentConfig.providerSettings?.chatProvider ??
      provider ??
      null;
    const visionModelForSession =
      agentConfig.providerSettings?.visionModel ?? agentConfig.providerSettings?.chatModel ?? null;

    await this.persistSessionContext(
      sessionPath,
      provider,
      agentConfig.providerSettings?.chatModel ?? null,
      normalizedSessionContext,
      visionProviderForSession,
      visionModelForSession,
      agentConfig.version ?? null
    );

    if (args.enable_agent_mode === true) {
      await this.enableAgentMode(sessionId, sessionPath);
    }

    const attachments = await this.processAttachments(
      args.attachments as AttachmentArg[],
      sessionPath
    );
    const prompt = this.buildCreatePrompt(message, attachments, normalizedSessionContext);

    const attachmentMetadata = this.buildAttachmentMetadata(attachments);
    this.appendConversationEntry(
      sessionPath,
      {
        role: 'user',
        content: message,
        metadata: {
          provider,
          source: this.id,
          attachments: attachmentMetadata,
        },
      },
      {
        agentId,
        sessionId,
        agentName: agentConfig.name ?? agentId,
        windowTitle: message,
      }
    );

    if (awaitResponse) {
      // Synchronous mode: wait for the LLM response
      const answer = await this.invokeProvider({
        agentId,
        sessionId,
        sessionPath,
        prompt,
        agentConfig,
      });

      this.appendConversationEntry(
        sessionPath,
        {
          role: 'assistant',
          content: answer,
          metadata: {
            provider,
            source: this.id,
          },
        },
        {
          agentId,
          sessionId,
          agentName: agentConfig.name ?? agentId,
        }
      );

      return {
        content: [{ type: 'text', text: answer }],
        isError: false,
        _meta: {
          agentId,
          sessionId,
          provider,
          attachmentCount: attachments.length,
        },
      };
    }

    // Fire-and-forget mode (default for new sessions)
    this.scheduleBackgroundInvocation({
      agentId,
      sessionId,
      sessionPath,
      prompt,
      agentConfig,
    });

    const summary = this.buildAsyncSummary(agentId, sessionId, sessionPath, attachments.length);

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        agentId,
        sessionId,
        provider,
        attachmentCount: attachments.length,
      },
    };
  }

  /**
   * Send follow-up to existing session
   */
  private async sendFollowUp(
    args: SendMessageInput,
    agentId: string,
    sessionId: string,
    agentConfig: AgentConfig,
    provider: Provider,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const message = args.message.trim();
    const sessionPath = this.assertSessionExists(agentId, sessionId);
    const attachments = await this.processAttachments(
      args.attachments as AttachmentArg[],
      sessionPath
    );
    const historyLimit =
      typeof args.history_limit === 'number' && Number.isFinite(args.history_limit)
        ? Math.min(Math.max(Math.trunc(args.history_limit), 1), 200)
        : 20;

    const history = loadConversationHistory({ agentId, sessionId, limit: historyLimit });
    const filteredHistory = history.filter(entry => {
      if (entry.role !== 'tool') return true;
      const toolName = entry.toolName?.toLowerCase();
      if (!toolName) return true;
      return !['p1_system_chat', 'p1_system_wait'].includes(toolName);
    });
    const historyBlock = formatConversationHistory(filteredHistory);
    const prompt = this.buildFollowUpPrompt(historyBlock, message, attachments);

    // Process image attachment if provided
    let imageAttachment: { path: string; mimeType: string } | undefined;
    if (args.image_attachment?.path) {
      const imagePath = args.image_attachment.path;
      const mimeType =
        args.image_attachment.mime_type ||
        inferMimeTypeFromPath(imagePath) ||
        'application/octet-stream';
      imageAttachment = { path: imagePath, mimeType };
    }

    const attachmentMetadata = this.buildAttachmentMetadata(attachments);
    this.appendConversationEntry(
      sessionPath,
      {
        role: 'user',
        content: message,
        metadata: {
          provider,
          source: this.id,
          attachments: attachmentMetadata,
          imageAttachment: imageAttachment
            ? { path: imageAttachment.path, mimeType: imageAttachment.mimeType }
            : undefined,
        },
      },
      {
        agentId,
        sessionId,
        agentName: agentConfig.name ?? agentId,
        windowTitle: message,
      }
    );

    const answer = await this.invokeProvider({
      agentId,
      sessionId,
      sessionPath,
      prompt,
      agentConfig,
      imageAttachment,
    });

    this.appendConversationEntry(
      sessionPath,
      {
        role: 'assistant',
        content: answer,
        metadata: {
          provider,
          source: this.id,
        },
      },
      {
        agentId,
        sessionId,
        agentName: agentConfig.name ?? agentId,
      }
    );

    const summary = this.buildFollowUpSummary(sessionId, message, answer, attachments);

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        agentId,
        sessionId,
        provider,
        attachmentCount: attachments.length,
      },
    };
  }

  /**
   * Hidden mode: invoke LLM without session or conversation history.
   * No files are created. Useful for ephemeral tasks like intent classification.
   */
  private async invokeHidden(
    args: SendMessageInput,
    agentId: string,
    agentConfig: AgentConfig,
    provider: Provider
  ): Promise<CallToolResult> {
    const message = args.message.trim();
    const { invokeSessionHidden } = await import('../../../../chat/chat-orchestrator-service');

    // Use 'hidden' as the session ID - this is recognized by filters to skip persistence
    // and exclude from conversation lists. Using exact 'hidden' matches the pattern checks
    // in agent-management-service.ts (e.g., sessionPath.endsWith('/hidden'))
    const ephemeralSessionId = 'hidden';

    try {
      const result = await invokeSessionHidden({
        agentId,
        sessionId: ephemeralSessionId,
        query: message,
        provider,
        model: agentConfig.providerSettings?.chatModel ?? null,
      });

      if (!result.success) {
        return this.createErrorResult('Hidden invocation failed - provider returned false');
      }

      if (!result.response) {
        return this.createErrorResult('Hidden invocation completed but no response captured');
      }

      return {
        content: [{ type: 'text', text: result.response }],
        isError: false,
        _meta: {
          agentId,
          provider,
          hidden: true,
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Hidden invocation failed: ${errorMsg}`);
    }
  }

  /**
   * Send multiple messages in parallel (batch operation)
   * Note: send_messages action is not yet in schema, using untyped args
   */
  private async sendMessages(
    args: {
      chats?: Array<{
        agent_id?: string;
        session_id?: string;
        provider?: string;
        initial_text: string;
        attachments?: AttachmentArg[];
        context?: string;
      }>;
    },
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const chats = args.chats;
    if (!Array.isArray(chats) || chats.length === 0) {
      return this.createErrorResult('chats array is required for send_messages action.');
    }

    const executions = await Promise.all(
      chats.map(async spec => {
        try {
          const agentId = this.resolveAgentId(spec.agent_id, context);
          if (!agentId) throw new Error('Agent ID required');

          const agentConfig = await this.agentService.getAgent(agentId);
          if (!agentConfig) throw new Error(`Agent '${agentId}' not found`);

          const provider =
            (spec.provider as Provider | undefined) ||
            (agentConfig.providerSettings?.chatProvider as Provider | undefined);
          if (!provider) throw new Error('No provider configured');

          const { sessionId, sessionPath } = spec.session_id
            ? {
                sessionId: spec.session_id,
                sessionPath: this.ensureSessionDirectory(agentId, spec.session_id),
              }
            : await this.createNewSession(agentId, agentConfig);

          const attachments = await this.processAttachments(
            spec.attachments as AttachmentArg[],
            sessionPath
          );
          const prompt = this.buildCreatePrompt(
            spec.initial_text,
            attachments,
            spec.context ?? null
          );

          this.appendConversationEntry(
            sessionPath,
            {
              role: 'user',
              content: spec.initial_text,
              metadata: { provider, source: this.id },
            },
            {
              agentId,
              sessionId,
              agentName: agentConfig.name ?? agentId,
              windowTitle: spec.initial_text,
            }
          );

          this.scheduleBackgroundInvocation({
            agentId,
            sessionId,
            sessionPath,
            prompt,
            agentConfig,
          });

          return { agentId, sessionId, provider, summary: 'queued', error: null };
        } catch (error) {
          return {
            agentId: spec.agent_id ?? 'unknown',
            sessionId: spec.session_id ?? 'unknown',
            provider: spec.provider ?? 'unknown',
            summary: 'failed',
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
    );

    const successful = executions.filter(e => !e.error);
    const failed = executions.filter(e => e.error);

    const lines = [
      `Started ${successful.length}/${executions.length} chats.`,
      ...successful.map(r => `- [${r.agentId}] ${r.sessionId} via ${r.provider}`),
      ...(failed.length > 0
        ? ['', 'Failed:', ...failed.map(r => `- ${r.agentId}: ${r.error}`)]
        : []),
    ];

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      isError: failed.length === executions.length,
      _meta: { executions },
    };
  }

  /**
   * View chat history
   */
  private async viewChat(args: ViewInput, context?: ToolExecutionContext): Promise<CallToolResult> {
    // View action gets agent_id from context since it's not in the schema
    const agentId = this.resolveAgentId(undefined, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required to view chat history.');
    }

    const sessionId = this.resolveSessionId(args.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to view chat history.');
    }

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    if (!this.sessionExists(sessionPath)) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${agentId}'.`
      );
    }

    const limit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.min(Math.max(Math.trunc(args.limit), 1), 200)
        : 20;
    const history = loadConversationHistory({ agentId, sessionId, limit });

    if (history.length === 0) {
      return {
        content: [{ type: 'text', text: `No chat history recorded yet for session ${sessionId}.` }],
        isError: false,
        _meta: { agentId, sessionId, entries: [] },
      };
    }

    const summary = formatConversationHistory(history);
    const formattedList = history.map(entry => ({
      role: entry.role,
      content: entry.content,
      timestamp: entry.timestamp,
      truncated: entry.truncated,
    }));

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        agentId,
        sessionId,
        entries: formattedList,
      },
    };
  }

  // Helper methods

  private async createNewSession(agentId: string, agentConfig: AgentConfig) {
    const sessionId = this.generateSessionId();
    const sessionPath = await this.sessionManager.initializeSession({
      agentId,
      sessionId,
      agentName: agentConfig.name,
      agentDescription: agentConfig.description,
      tools: agentConfig.toolIds ?? [],
    });
    return { sessionId, sessionPath };
  }

  private async persistSessionContext(
    sessionPath: string,
    provider: Provider,
    model: string | null,
    context: string | null,
    visionProvider?: Provider | null,
    visionModel?: string | null,
    agentVersion?: number | null
  ): Promise<void> {
    const configPath = path.join(sessionPath, 'session-config.json');
    const timestamp = new Date().toISOString();

    let existing: Record<string, unknown> | null = null;
    if (fs.existsSync(configPath)) {
      try {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        existing = JSON.parse(raw);
      } catch (error) {
        console.warn('[ChatTool] Failed to parse existing session-config.json:', error);
      }
    }

    const nextConfig: Record<string, unknown> = {
      ...(existing ?? {}),
      providerSettings: {
        ...(existing?.providerSettings as Record<string, unknown> | undefined),
        chatProvider: provider,
        chatModel: model ?? null,
        visionProvider: visionProvider ?? null,
        visionModel: visionModel ?? null,
      },
      providerSource: 'session',
      visionProviderSource: 'session',
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    if (typeof agentVersion === 'number') {
      nextConfig.agentVersion = agentVersion;
    } else if (existing?.agentVersion !== undefined) {
      nextConfig.agentVersion = existing.agentVersion;
    }

    if (context) {
      nextConfig.context = context;
    } else if (existing?.context) {
      nextConfig.context = existing.context;
    }

    try {
      await fs.promises.writeFile(configPath, JSON.stringify(nextConfig, null, 2), 'utf-8');
    } catch (error) {
      console.warn('[ChatTool] Failed to persist session-config.json:', error);
    }
  }

  private buildCreatePrompt(
    message: string,
    attachments: ProcessedAttachment[],
    sessionContext: string | null
  ): string {
    const sections = [
      'You are being invoked via `p1_system_chat`. Answer the request below using the embedded attachments as context.',
    ];
    if (sessionContext) {
      sections.push(`Session context:\n${sessionContext}`);
    }
    sections.push(`User Request:\n${message.trim()}`);

    const attachmentBlocks = this.buildAttachmentSection(attachments);
    if (attachmentBlocks.length > 0) {
      sections.push(...attachmentBlocks);
    }

    sections.push(
      'Respond with the best possible answer referencing the attachments when helpful.'
    );
    return sections.join('\n\n');
  }

  private buildFollowUpPrompt(
    historyBlock: string,
    message: string,
    attachments: ProcessedAttachment[]
  ): string {
    const sections = [
      'You are continuing an existing chat triggered via `p1_system_chat`. Use the history below to stay consistent with prior context.',
      `Conversation history (oldest → newest):\n${historyBlock}`,
      `New follow-up message:\n${message.trim()}`,
    ];

    const attachmentBlocks = this.buildAttachmentSection(attachments);
    if (attachmentBlocks.length > 0) {
      sections.push(...attachmentBlocks);
    }

    sections.push(
      'Respond to the follow-up, referencing attachments and prior context where helpful.'
    );
    return sections.join('\n\n');
  }

  private buildAsyncSummary(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    attachmentCount: number
  ): string {
    const lines = [
      `Chat request queued for agent ${agentId}.`,
      `Session ID: ${sessionId}`,
      `Working directory: ${sessionPath}`,
    ];

    if (attachmentCount > 0) {
      lines.push(`Attachments embedded: ${attachmentCount}`);
    }

    lines.push(
      '',
      'Next steps:',
      '1. Call `p1_system_wait` for 5-10 seconds to give the provider time to respond.',
      '2. Call `p1_system_chat` with action: "view" and this session ID to read the conversation.',
      'Repeat wait + view until the assistant finishes or a follow-up is needed.'
    );

    return lines.join('\n');
  }

  private buildFollowUpSummary(
    sessionId: string,
    message: string,
    answer: string,
    attachments: ProcessedAttachment[]
  ): string {
    const lines = [
      `**Follow-up sent to session ${sessionId}**`,
      '',
      '**Request**',
      message,
      '',
      '**Response**',
      answer,
    ];

    if (attachments.length > 0) {
      lines.push('', '**Attachments**');
      attachments.forEach(att => {
        lines.push(`- ${att.label} (${att.sizeLabel}${att.mimeType ? `, ${att.mimeType}` : ''})`);
      });
    }

    return lines.join('\n');
  }

  private scheduleBackgroundInvocation(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    agentConfig?: AgentConfig | null;
  }): void {
    void (async () => {
      try {
        const success = await invokeSession({
          agentId: params.agentId,
          sessionId: params.sessionId,
          query: params.prompt,
          model: params.agentConfig?.providerSettings?.chatModel ?? null,
          suppressUserMessageLog: true,
          recordUserMessage: false,
        });
        if (!success) {
          throw new Error('invokeSession returned false');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[ChatTool] Provider invocation failed for session ${params.sessionId}:`,
          error
        );
        this.appendConversationEntry(
          params.sessionPath,
          {
            role: 'system',
            content: `Provider invocation failed: ${message}`,
            metadata: {
              provider: params.agentConfig?.providerSettings?.chatProvider ?? 'unknown',
              source: this.id,
              error: true,
            },
          },
          {
            agentId: params.agentId,
            sessionId: params.sessionId,
            agentName: params.agentConfig?.name ?? params.agentId,
          }
        );
      }
    })();
  }

  private async enableAgentMode(sessionId: string, sessionPath: string): Promise<void> {
    try {
      setSessionAutoApproveTools(sessionId, true);
      await updateSessionAgentMode(sessionPath, { autoApproveTools: true });
      console.log(`[ChatTool] Agent mode enabled (autoApproveTools=true) for session ${sessionId}`);
    } catch (error) {
      console.warn('[ChatTool] Failed to enable agent mode for session:', error);
    }
  }

  /**
   * Set agent mode (auto-approve tools) for a session
   */
  private async setAgentMode(
    args: { sessionId?: string; autoApproveTools?: boolean },
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = this.resolveAgentId(undefined, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required.');
    }

    const sessionId = this.resolveSessionId(args.sessionId, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to set agent mode.');
    }

    const autoApprove = args.autoApproveTools === true;

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );

    if (!this.sessionExists(sessionPath)) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${agentId}'.`
      );
    }

    try {
      setSessionAutoApproveTools(sessionId, autoApprove);
      await updateSessionAgentMode(sessionPath, { autoApproveTools: autoApprove });

      const modeLabel = autoApprove ? 'enabled' : 'disabled';
      console.log(`[ChatTool] Agent mode ${modeLabel} for session ${sessionId}`);

      return {
        content: [{ type: 'text', text: `Agent mode ${modeLabel} for session ${sessionId}.` }],
        isError: false,
        _meta: { sessionId, autoApproveTools: autoApprove },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatTool] Failed to set agent mode:', error);
      return this.createErrorResult(`Failed to set agent mode: ${message}`);
    }
  }

  /**
   * Set voice mode for a session
   */
  private async setVoiceMode(
    args: { sessionId?: string; agentId?: string; voiceMode?: boolean },
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || this.resolveAgentId(undefined, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required.');
    }

    const sessionId = this.resolveSessionId(args.sessionId, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to set voice mode.');
    }

    const voiceMode = args.voiceMode === true;

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );

    if (!this.sessionExists(sessionPath)) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${agentId}'.`
      );
    }

    try {
      await updateSessionVoiceMode(sessionPath, voiceMode);

      const modeLabel = voiceMode ? 'enabled' : 'disabled';
      console.log(`[ChatTool] Voice mode ${modeLabel} for session ${sessionId}`);

      return {
        content: [{ type: 'text', text: `Voice mode ${modeLabel} for session ${sessionId}.` }],
        isError: false,
        _meta: { sessionId, voiceMode },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ChatTool] Failed to set voice mode:', error);
      return this.createErrorResult(`Failed to set voice mode: ${message}`);
    }
  }

  private sessionExists(sessionPath: string): boolean {
    return (
      fs.existsSync(sessionPath) && fs.existsSync(path.join(sessionPath, 'conversation.jsonl'))
    );
  }
}
