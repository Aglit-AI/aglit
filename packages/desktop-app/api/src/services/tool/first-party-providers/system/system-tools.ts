/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import {
  CallToolResult,
  ExtendedJSONSchema,
  P1AgentInput,
  P1ChatInput,
  P1TodoInput,
  SessionBugReport,
  sanitizeBugReports,
  TOOL_SCHEMAS,
  getToolSchema,
} from '@aglit-ai/types';

// Extract preview variant from unified agent input (legacy alias)
type P1SystemPreviewAgentInput = Extract<P1AgentInput, { action: 'preview' }>;
import { inject, singleton } from 'tsyringe';

import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../../../config/app-scheme';
import { PathManager } from '../../../../utils/path-manager';
import { AgentManagementService } from '../../../agent/agent-management-service';
import {
  ManualActionChoice,
  PausedToolService,
  PendingApprovalEntry,
  toSessionPausedAction,
} from '../../../agent/paused-tool-service';
import { AgentSyncService } from '../../../default/agent-sync-service';
import { readAgentMemories, writeAgentMemories } from '../../../agent/agent-memory-storage';
import { writeSuggestedPhrases } from '../../../agent/agent-suggested-phrases-storage';
import * as appMemoryService from '../../../memory/app-memory-service';
import * as websiteMemoryService from '../../../memory/website-memory-service';
import { buildSystemPromptWithAssets } from '../../../agent/agent-system-prompt-service';
import { EvaluationStorageService } from '../../../agent/evaluation-storage-service';
import { ChatHistoryService } from '../../../chat/chat-history-service';
import { ConversationSearchService } from '../../../chat/conversation-search-service';
import {
  ChatOrchestratorService,
  emitEventToSession,
  getThinkingChainCount,
  getLastUserMessageTime,
  getSessionStartTime,
  getToolsUsedCount,
  killProcessBySessionId,
  sendDesktopSessionCompletedNotification,
  setSessionPendingApproval,
  wasSessionFinalized,
} from '../../../chat/chat-orchestrator-service';
import { SessionTodoService } from '../../../chat/session-todo-service';
import { SessionManager } from '../../../core/session-manager';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../../../live-stream/stream-state-repository';
import { RemoteMcpSessionService } from '../../../remote/remote-mcp-session-service';
import { TaskService } from '../../../task/task-service';
import { TaskWebhookService } from '../../../task/task-webhook-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import type { ToolsProviderService } from '../../tools-provider-service';
import { BaseTool } from '../base-tool';
import { ApiKeyService } from '../../../auth/api-key-service';
import { RemoteAccessService } from '../../../remote/remote-access-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { WindowRecordingService } from '../../../core/window/window-recording-service';
// Consolidated tools
// NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider (not here)
import { CameraTool } from './tools/camera-tool';
import { ChatTool } from './tools/chat-tool';
import { ChatHistoryTool } from './tools/chat-history-tool';
import { CreateApiKeyTool } from './tools/create-api-key-tool';
import { BrowserProfileTool } from './tools/browser-profile-tool';
import { DesktopAppProfileTool } from './tools/desktop-app-profile-tool';
import { DesktopSessionTool } from './tools/desktop-session-tool';
import { TerminalProfileTool } from './tools/terminal-profile-tool';
import { ExecuteToolsTool } from './tools/execute-tools';
import { ListToolNamesTool } from './tools/list-tool-names';
import { PreviewAgentTool } from './tools/preview-agent-tool';
import { PublicChatTool } from './tools/public-chat-tool';
// SpeakTool removed - all speak actions now route through AvatarTool with action: 'speak'
import { TaskTool } from './tools/task-tool';
import { TranscribeSpeechTool } from './tools/transcribe-speech-tool';
import { AvatarTool } from './tools/avatar-tool';
import { TaskWebhookTool } from './tools/task-webhook-tool';
import { TodoTool } from './tools/todo-tool';
import { ApprovalsTool } from './tools/approvals-tool';
import { UpdateSystemTool } from './tools/update-system-tool';
import { ViewLiveStreamsTool } from './tools/view-live-streams-tool';
import { WaitTool } from './tools/wait-tool';
import { CameraCaptureService } from '../../../core/camera/camera-capture-service';
import { RemoteCameraService } from '../../../core/camera/remote-camera-service';
const MAX_FOLLOW_UP_SUGGESTIONS = 6;

/**
 * NOTE: The following tool IDs are used by the *remote MCP server only*:
 *
 *   - p1_system_copy_user_message
 *   - p1_system_copy_assistant_response
 *   - p1_system_stop_session
 *
 * They are:
 *   • NOT registered through getTools()
 *   • NOT exposed as normal agent tools
 *
 * Instead, the remote MCP HTTP router:
 *   • declares these tools in its own ListTools response
 *   • calls SystemToolsProvider.executeTool(...) directly for them
 *
 * This ensures they are ONLY available in the remote MCP integration and
 * never show up in the regular desktop/agent tool registry.
 */

@singleton()
export class SystemToolsProvider {
  name = 'System';
  requiresAuth = false;
  // System runtime tools (used by agents at runtime)
  private listToolsTool: ListToolNamesTool;
  private executeToolsTool: ExecuteToolsTool;
  // speakTool removed - speak is now handled by avatarTool with action: 'speak'
  private transcribeSpeechTool: TranscribeSpeechTool;
  private avatarTool: AvatarTool;
  private waitTool: WaitTool;
  private updateSystemTool: UpdateSystemTool;
  private viewLiveStreamsTool: ViewLiveStreamsTool;
  private cameraTool: CameraTool;

  // Consolidated tools
  // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
  private chatTool: ChatTool;
  private chatHistoryTool: ChatHistoryTool;
  private todoTool: TodoTool;
  private approvalsTool: ApprovalsTool;
  private taskTool: TaskTool;
  private taskWebhookTool: TaskWebhookTool;
  private publicChatTool: PublicChatTool;
  private createApiKeyTool: CreateApiKeyTool;
  private previewAgentTool: PreviewAgentTool;
  private browserProfileTool: BrowserProfileTool;
  private terminalProfileTool: TerminalProfileTool;
  private desktopAppProfileTool: DesktopAppProfileTool;
  private desktopSessionTool: DesktopSessionTool;

  // ToolsProviderService for list_tools
  private toolsProviderService?: ToolsProviderService;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('EvaluationStorageService') private evaluationService: EvaluationStorageService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject(ChatOrchestratorService) private sessionOrchestrator: ChatOrchestratorService,
    @inject(RemoteMcpSessionService) private remoteMcpSessionService: RemoteMcpSessionService,
    @inject(StreamStateRepository) private streamStateRepository: StreamStateRepository,
    @inject(TaskService) private readonly taskService: TaskService,
    @inject(TaskWebhookService) private readonly taskWebhookService: TaskWebhookService,
    @inject(ChatHistoryService) private readonly chatHistoryService: ChatHistoryService,
    @inject(ConversationSearchService)
    private readonly conversationSearchService: ConversationSearchService,
    @inject(SessionTodoService) private readonly sessionTodoService: SessionTodoService,
    @inject('RemoteAccessService') private readonly remoteAccessService: RemoteAccessService,
    @inject(ApiKeyService) private readonly apiKeyService: ApiKeyService,
    @inject(AgentSyncService) private readonly agentSyncService: AgentSyncService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamService: LiveStreamControllerService,
    @inject(CameraCaptureService) private readonly cameraCaptureService: CameraCaptureService,
    @inject(RemoteCameraService) private readonly remoteCameraService: RemoteCameraService,
    @inject(DesktopService) private readonly desktopService: DesktopService,
    @inject(WindowRecordingService)
    private readonly windowRecordingService: WindowRecordingService,
    @inject(PausedToolService) private readonly toolApprovalService: PausedToolService
  ) {
    // System runtime tools
    this.listToolsTool = new ListToolNamesTool();
    this.executeToolsTool = new ExecuteToolsTool();
    // speakTool removed - speak is handled by avatarTool
    this.transcribeSpeechTool = new TranscribeSpeechTool();
    this.avatarTool = new AvatarTool();
    this.waitTool = new WaitTool();
    this.viewLiveStreamsTool = new ViewLiveStreamsTool(this.streamStateRepository);
    this.updateSystemTool = new UpdateSystemTool();
    this.cameraTool = new CameraTool(this.cameraCaptureService, this.remoteCameraService);

    // Consolidated tools
    // ChatHistoryTool must be created first since ChatTool delegates to it
    this.chatHistoryTool = new ChatHistoryTool(
      this.chatHistoryService,
      this.conversationSearchService
    );
    this.chatTool = new ChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator,
      this.chatHistoryTool
    );
    this.todoTool = new TodoTool(this.sessionTodoService, this.chatHistoryService);
    this.approvalsTool = new ApprovalsTool(this.agentService, this.toolApprovalService);
    this.taskTool = new TaskTool(this.taskService);
    this.taskWebhookTool = new TaskWebhookTool(this.taskWebhookService);
    this.publicChatTool = new PublicChatTool(this.remoteAccessService);
    // NOTE: AgentTool is registered by AgentBuilderProvider
    this.createApiKeyTool = new CreateApiKeyTool(this.apiKeyService);
    this.previewAgentTool = new PreviewAgentTool(this.agentSyncService);
    this.browserProfileTool = new BrowserProfileTool();
    this.terminalProfileTool = new TerminalProfileTool();
    this.desktopAppProfileTool = new DesktopAppProfileTool();
    this.desktopSessionTool = new DesktopSessionTool(
      this.desktopService,
      this.windowRecordingService
    );
  }

  /**
   * Update the ToolsProviderService reference for list_tools
   * Called by FirstPartyToolsProviderService after initialization
   */
  public setToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
    this.listToolsTool.setDependencies?.(service, undefined, undefined, undefined, undefined);
  }

  getTools(): ProviderTool[] {
    // System runtime tools (only those with schemas)
    // NOTE: p1_system_list_tools, p1_system_execute_tools, p1_system_speak, p1_system_wait,
    //       p1_system_view_live_streams, p1_system_chat_history are NOT in schema - they're
    //       routed via p1_system_core or kept for backwards compatibility in executeTool()
    const systemRuntimeTools = [
      this.updateSystemTool,
      this.cameraTool,
      this.desktopSessionTool,
      this.transcribeSpeechTool,
      this.avatarTool,
    ].map(tool => this.toProviderTool(tool));

    // NOTE: Finalize is now handled by p1_system_core with action: finalize

    // Consolidated tools (Builder category)
    // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
    // NOTE: createApiKeyTool, previewAgentTool are NOT in schema
    const consolidatedBuilderTools = [
      { ...this.toProviderTool(this.chatTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.todoTool), categories: ['System'] },
      { ...this.toProviderTool(this.approvalsTool), categories: ['System'] },
      { ...this.toProviderTool(this.taskTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.taskWebhookTool), categories: ['Builder', 'System'] },
      // NOTE: publicChatTool is NOT registered separately - its publish/unpublish actions
      // are handled by chatTool which delegates to publicChatTool internally
      { ...this.toProviderTool(this.browserProfileTool), categories: ['System'] },
      { ...this.toProviderTool(this.terminalProfileTool), categories: ['System'] },
      { ...this.toProviderTool(this.desktopAppProfileTool), categories: ['System'] },
    ];

    // Entity memory tools (consolidated action-based tool)
    // p1_memory is the unified tool with type: 'app' | 'website'
    // NOTE: p1_system_app_memory and p1_system_website_memory are REMOVED from schema
    //       They are handled via executeTool() for backwards compatibility but NOT exposed
    const memoryTools: ProviderTool[] = [this.schemaTool('p1_memory')];

    // Core consolidated tool (speak, wait, finalize, approve, reject, stop_session, update)
    const coreTool = this.schemaTool('p1_system');

    // Remote tool (only for remote MCP access - web/mobile clients)
    const remoteTool = this.schemaTool('p1_remote');

    const tools: ProviderTool[] = [
      // System runtime tools first
      ...systemRuntimeTools,
      // Core consolidated tool (speak, wait, finalize, approve, reject, stop_session, update)
      coreTool,
      // Remote tool (for remote MCP access)
      remoteTool,
      // Consolidated builder tools
      ...consolidatedBuilderTools,
      // Entity memory tools
      ...memoryTools,
    ];

    return tools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        ...tool,
        providerId: providerType,
        providerType,
        providerName,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      // ────────────────────────────────────────────
      // SYSTEM RUNTIME TOOLS
      // ────────────────────────────────────────────
      case 'p1_system_list_tools':
      case 'p1_system_list_tool_names': // Legacy alias
        return this.listToolsTool.execute(args, context);

      case 'p1_system_execute_tools':
        return this.executeToolsTool.execute(args, context);

      case 'p1_system_get_system_prompt':
        return this.getSystemPrompt(args, context);

      // NOTE: p1_system_finalize_message removed - use p1_system_core with action: finalize
      // NOTE: p1_system_speak removed - use p1_avatar with action: speak

      case 'p1_system_wait':
        return this.waitTool.execute(args, context);

      case 'p1_system_update_system':
        return this.updateSystemTool.execute(args, context);

      case 'p1_system_view_live_streams':
        return this.viewLiveStreamsTool.execute(args, context);

      case 'p1_camera':
      case 'p1_system_camera':
        return this.cameraTool.execute(args, context);

      case 'p1_system_transcribe_speech':
        return this.transcribeSpeechTool.execute(args, context);

      case 'p1_avatar':
        return this.avatarTool.execute(args, context);

      // ────────────────────────────────────────────
      // CONSOLIDATED CORE TOOL
      // Routes based on action: wait, finalize, approve, reject, stop_session, update
      // Note: speak action removed - use p1_avatar with action: speak instead
      // ────────────────────────────────────────────
      case 'p1_system':
      case 'p1_system_core': {
        const action = args.action as string;
        switch (action) {
          case 'wait':
            return this.waitTool.execute(args, context);
          case 'finalize':
            return this.finalizeTask(args, context);
          case 'approve':
          case 'reject':
            return this.handleToolApproval(args, context);
          case 'stop_session':
            return this.handleStopSession(args, context);
          case 'update':
            return this.updateSystemTool.execute(args, context);
          case 'expand_live_stream':
            return this.handleExpandLiveStream(args, context);
          case 'collapse_live_stream':
            return this.handleCollapseLiveStream(args, context);
          case 'replay_speech':
            return this.handleReplaySpeech(args, context);
          case 'view_speech':
            return this.viewSpeech(args, context);
          case 'play_audio':
            return this.handlePlayAudio(args, context);
          case 'play_video':
            return this.handlePlayVideo(args, context);
          case 'manual_intervention':
            return this.handleManualIntervention(args, context);
          default:
            return {
              content: [{ type: 'text', text: `Unknown p1_system action: ${action}` }],
              isError: true,
            };
        }
      }

      // ────────────────────────────────────────────
      // REMOTE TOOL
      // Only available via remote access (not in local desktop sessions)
      // ────────────────────────────────────────────
      case 'p1_remote': {
        const remoteAction = args.action as string;
        switch (remoteAction) {
          case 'copy_message': {
            const messageType = args.type as 'assistant_response' | 'user_message';
            const role = messageType === 'assistant_response' ? 'assistant' : 'user';
            return this.mcpCopyMessage(role, args, context);
          }
          case 'stop_session':
            return this.handleStopSession(args, context);
          case 'get_system_prompt':
            return this.getSystemPrompt(args, context);
          default:
            return {
              content: [{ type: 'text', text: `Unknown p1_remote action: ${remoteAction}` }],
              isError: true,
            };
        }
      }

      // ────────────────────────────────────────────
      // CONSOLIDATED TOOLS
      // ────────────────────────────────────────────
      case 'p1_chat':
      case 'p1_system_chat': {
        // Route publish/unpublish actions to publicChatTool
        const chatAction = (args as P1ChatInput).action;
        if (chatAction === 'publish' || chatAction === 'unpublish') {
          return this.publicChatTool.execute(
            args as Extract<P1ChatInput, { action: 'publish' | 'unpublish' }>,
            context
          );
        }
        // Route get_config/update_config actions to RemoteAccessService
        if (chatAction === 'get_config') {
          return this.handleGetConfig(
            args as Extract<P1ChatInput, { action: 'get_config' }>,
            context
          );
        }
        if (chatAction === 'update_config') {
          return this.handleUpdateConfig(
            args as Extract<P1ChatInput, { action: 'update_config' }>,
            context
          );
        }
        return this.chatTool.execute(args as P1ChatInput, context);
      }

      case 'p1_system_chat_history':
        return this.chatHistoryTool.execute(args, context);

      case 'p1_todo':
      case 'p1_system_todo': {
        const result = await this.todoTool.execute(args as P1TodoInput, context);
        // Emit event to update UI for add/mark_done actions
        const action = (args as P1TodoInput).action;
        if (context?.sessionId && (action === 'add' || action === 'mark_done')) {
          void this.emitTodosUpdated(context.agentId, context.sessionId);
        }
        return result;
      }

      case 'p1_approvals':
        return this.approvalsTool.execute(args as any, context);

      case 'p1_task':
      case 'p1_system_task':
        return this.taskTool.execute(args, context);

      case 'p1_system_task_webhook':
        return this.taskWebhookTool.execute(args, context);

      case 'p1_system_public_chat':
        // Cast to P1ChatInput since PublicChatTool only handles publish/unpublish actions
        return this.publicChatTool.execute(
          args as unknown as Extract<P1ChatInput, { action: 'publish' | 'unpublish' }>,
          context
        );

      // Handle publish/unpublish as part of p1_chat (new consolidated tool)
      // Note: p1_chat is handled above - these are additional cases for backward compat

      // NOTE: p1_system_agent is handled by AgentBuilderProvider

      case 'p1_system_create_api_key':
        return this.createApiKeyTool.execute(args, context);

      case 'p1_system_preview_agent':
        return this.previewAgentTool.execute(args as P1SystemPreviewAgentInput, context);

      case 'p1_browser_profile':
      case 'p1_system_browser_profile':
        return this.browserProfileTool.execute(args, context);

      case 'p1_terminal_profile':
      case 'p1_system_terminal_profile':
        return this.terminalProfileTool.execute(args, context);

      case 'p1_desktop_profile':
      case 'p1_system_desktop_app_profile':
        return this.desktopAppProfileTool.execute(args, context);

      case 'p1_system_desktop_session':
        return this.desktopSessionTool.execute(args, context);

      // ────────────────────────────────────────────
      // ENTITY MEMORY TOOLS
      // ────────────────────────────────────────────
      case 'p1_memory':
      case 'p1_system_memory': {
        // Unified memory tool - routes based on type
        const memType = args.type as 'app' | 'website';
        if (memType === 'app') {
          return this.handleAppMemoryAction(args);
        } else if (memType === 'website') {
          return this.handleWebsiteMemoryAction(args);
        }
        return {
          content: [
            { type: 'text', text: `Invalid memory type: ${memType}. Use 'app' or 'website'.` },
          ],
          isError: true,
        };
      }

      case 'p1_system_app_memory':
        return this.handleAppMemoryAction(args);

      case 'p1_system_website_memory':
        return this.handleWebsiteMemoryAction(args);

      case 'p1_system_list_app_memories':
        return this.listAppMemories(args);

      case 'p1_system_get_app_memories':
        return this.getAppMemories(args);

      case 'p1_system_create_app_memory':
        return this.createAppMemory(args);

      case 'p1_system_update_app_memory':
        return this.updateAppMemory(args);

      case 'p1_system_delete_app_memory':
        return this.deleteAppMemory(args);

      case 'p1_system_list_website_memories':
        return this.listWebsiteMemories(args);

      case 'p1_system_get_website_memories':
        return this.getWebsiteMemories(args);

      case 'p1_system_create_website_memory':
        return this.createWebsiteMemory(args);

      case 'p1_system_update_website_memory':
        return this.updateWebsiteMemory(args);

      case 'p1_system_delete_website_memory':
        return this.deleteWebsiteMemory(args);

      // ────────────────────────────────────────────
      // REMOTE MCP ONLY TOOLS
      // (Not exposed via getTools(), only called by MCP HTTP router)
      // ────────────────────────────────────────────
      case 'p1_system_start_session':
        return this.mcpStartSession(args, context);

      case 'p1_system_copy_user_message':
        return this.mcpCopyMessage('user', args, context);

      case 'p1_system_copy_assistant_response':
        return this.mcpCopyMessage('assistant', args, context);

      case 'p1_system_stop_session':
        return this.handleStopSession(args, context);

      case 'p1_system_tool_approval':
        return this.handleToolApproval(args, context);

      default:
        throw new Error(`Unknown system tool: ${toolName}`);
    }
  }

  private async mcpStartSession(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Cannot start a remote session without an agent context.',
          },
        ],
        isError: true,
      };
    }

    const agent = await this.agentService.getAgent(context.agentId).catch(() => null);
    const sessionId = `remote-${randomUUID()}`;

    try {
      await this.remoteMcpSessionService.ensureActiveSession({
        agentId: context.agentId,
        sessionId,
        agentName: agent?.name,
        agentDescription: agent?.description,
        toolIds: agent?.toolIds,
        agentVersion: agent?.version ?? null,
      });
    } catch (error) {
      console.warn('⚠️ [SystemToolsProvider] Failed to initialize remote MCP session:', error);
    }

    const payload = {
      x_aglit_session_id: sessionId,
      instructions:
        'Store this value and include it under the x_aglit_session_id field for every subsequent tool call.',
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        },
      ],
      isError: false,
      metadata: {
        sessionId,
      },
    };
  }

  private async getSystemPrompt(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      if (!context?.agentId) {
        return {
          content: [
            {
              type: 'text',
              text: 'No agent context available - cannot retrieve system prompt',
            },
          ],
          isError: true,
        };
      }

      const agent = await this.agentService.getAgent(context.agentId);

      if (!agent) {
        return {
          content: [
            {
              type: 'text',
              text: `Agent '${context.agentId}' not found in default agents configuration`,
            },
          ],
          isError: true,
        };
      }

      let memoryText: string | null = null;
      try {
        if (agent.memoryEnabled !== false) {
          memoryText = await readAgentMemories(context.agentId);
        }
      } catch (error) {
        console.warn(
          `⚠️ [SystemToolsProvider] Failed to load memories for agent ${context.agentId}:`,
          error
        );
      }

      const systemPrompt =
        buildSystemPromptWithAssets(agent, memoryText) ||
        `You are ${agent.name || context.agentId}`;

      const memorySection = this.formatMemoriesForPrompt(memoryText);

      const sessionId =
        context?.sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      const contentLines = [
        `**Agent:** ${agent.name || context.agentId}`,
        '',
        '**System Prompt:**',
        '',
        `${systemPrompt}. Respond in plain text only, do not create any interactive artifact or side panel.`,
        '',
        '**Stored Memories:**',
        '',
        memorySection,
        '',
        memoryText
          ? 'Use `p1_system_finalize_message` to revise these memories and keep them fresh for future sessions.'
          : 'Call `p1_system_finalize_message` with a new memory rewrite (<=5KB) so the agent can remember this session.',
        '',
        '**Session Storage:**',
        '',
        'All session data for this agent is stored at `~/.aglit-ai/sessions/` (relative to your container home directory).',
        'This includes terminal sessions, browser recordings, desktop captures, screenshots, and network traces from all past sessions.',
        'You can access these files directly using terminal tools or file operations to review past sessions and learn from previous interactions.',
        '',
        `**Session ID:** ${sessionId}`,
      ];

      return {
        content: [
          {
            type: 'text',
            text: contentLines.join(''),
          },
        ],
        isError: false,
        _meta: {
          systemPrompt,
          sessionId,
          memories: memoryText,
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to get system prompt: ${error}`,
          },
        ],
        isError: true,
      };
    }
  }

  private toProviderTool(tool: BaseTool): ProviderTool {
    const spec = getToolSchema(tool.id);
    const inputSchema = this.ensureObjectSchema(
      (spec?.inputSchema as ExtendedJSONSchema | undefined) ?? tool.inputSchema
    );
    const outputSchema = spec?.outputSchema
      ? this.ensureObjectSchema(spec.outputSchema as ExtendedJSONSchema)
      : tool.outputSchema
        ? this.ensureObjectSchema(tool.outputSchema)
        : undefined;

    const { providerType, providerName } = deriveProviderMetadata(tool.id);
    const description = spec?.description || tool.description || '';
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    return {
      id: tool.id,
      name: tool.name,
      displayName: spec?.displayName || tool.displayName,
      description,
      shortDescription,
      categories: (tool as any).categories || ['System'],
      providerId: providerType,
      providerType,
      providerName,
      requiresAuth: false,
      autoExecute: tool.autoExecute,
      inputSchema,
      outputSchema,
    } as any;
  }

  private schemaTool(toolId: string): ProviderTool {
    const spec = getToolSchema(toolId);
    const { providerType, providerName } = deriveProviderMetadata(toolId);
    const description = spec?.description || '';
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    // p1_system and p1_todo should auto-execute - they're internal system operations
    const autoExecuteTools = ['p1_system', 'p1_system_core', 'p1_todo'];
    const shouldAutoExecute = autoExecuteTools.includes(toolId);

    return {
      id: toolId,
      name: toolId,
      displayName: spec?.displayName || toolId,
      description,
      shortDescription,
      categories: spec?.categories || ['System'],
      providerId: providerType,
      providerType,
      providerName,
      requiresAuth: false,
      autoExecute: shouldAutoExecute,
      inputSchema: this.ensureObjectSchema(spec?.inputSchema as ExtendedJSONSchema | undefined),
      outputSchema: spec?.outputSchema
        ? this.ensureObjectSchema(spec.outputSchema as ExtendedJSONSchema)
        : undefined,
    };
  }

  private formatMemoriesForPrompt(memories: string | null): string {
    if (!memories || memories.trim().length === 0) {
      return '- None stored.';
    }

    const trimmed = memories.trim();
    const MAX_SECTION_LENGTH = 4000;
    if (trimmed.length <= MAX_SECTION_LENGTH) {
      return trimmed;
    }

    const truncated = trimmed.slice(0, MAX_SECTION_LENGTH);
    return `${truncated}\n\n(Truncated — use \`p1_system_finalize_message\` to rewrite or read the full memory.)`;
  }

  private ensureObjectSchema(schema?: ExtendedJSONSchema): ExtendedJSONSchema & {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
  } {
    const normalized: ExtendedJSONSchema = schema ? { ...schema } : {};

    if (normalized.type !== 'object') {
      normalized.type = 'object';
    }

    if (!normalized.properties || typeof normalized.properties !== 'object') {
      normalized.properties = {};
    }

    return normalized as ExtendedJSONSchema & {
      type: 'object';
      properties?: Record<string, unknown>;
      required?: string[];
    };
  }

  /**
   * Handle get_config action for p1_chat
   */
  private async handleGetConfig(
    args: Extract<P1ChatInput, { action: 'get_config' }>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'agentId is required to get chat configuration.' }],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.getChatConfig(agentId);
      console.log('[p1_chat:get_config] Raw config:', {
        agentId,
        defaultVoiceMode: config.defaultVoiceMode,
        typeof: typeof config.defaultVoiceMode,
      });
      const preferences = config.preferences || {
        showBrowserStream: true,
        showTerminalStream: true,
        hideToolUse: false,
      };
      const normalized = {
        action: 'get_config' as const,
        success: true,
        agentId,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: config.requireApiKey !== false,
        updatedAt: config.updatedAt,
        ...(config.initialMessage && { initialMessage: config.initialMessage }),
        ...(config.customThemeCss && { customThemeCss: config.customThemeCss }),
        ...(typeof config.remotePublicChatEnabled === 'boolean' && {
          remotePublicChatEnabled: config.remotePublicChatEnabled,
        }),
        ...(config.remotePublicChatUrl && { remotePublicChatUrl: config.remotePublicChatUrl }),
        ...(typeof config.defaultVoiceMode === 'boolean' && {
          defaultVoiceMode: config.defaultVoiceMode,
        }),
      };
      console.log('[p1_chat:get_config] Normalized result:', {
        agentId,
        defaultVoiceMode: normalized.defaultVoiceMode,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(normalized, null, 2) }],
        isError: false,
        _meta: normalized,
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: error instanceof Error ? error.message : 'Failed to get chat configuration.',
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle update_config action for p1_chat
   */
  private async handleUpdateConfig(
    args: Extract<P1ChatInput, { action: 'update_config' }>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'agentId is required to update chat configuration.' }],
        isError: true,
      };
    }

    const updates: {
      preferences?: {
        showBrowserStream?: boolean;
        showTerminalStream?: boolean;
        hideToolUse?: boolean;
      };
      requireApiKey?: boolean;
      initialMessage?: string;
      customThemeCss?: string;
      defaultVoiceMode?: boolean;
    } = {};

    const prefs = (args as any).preferences;
    if (prefs && typeof prefs === 'object') {
      const prefUpdates: Record<string, boolean> = {};
      if (typeof prefs.showBrowserStream === 'boolean')
        prefUpdates.showBrowserStream = prefs.showBrowserStream;
      if (typeof prefs.showTerminalStream === 'boolean')
        prefUpdates.showTerminalStream = prefs.showTerminalStream;
      if (typeof prefs.hideToolUse === 'boolean') prefUpdates.hideToolUse = prefs.hideToolUse;
      if (Object.keys(prefUpdates).length > 0) updates.preferences = prefUpdates;
    }

    if (typeof (args as any).requireApiKey === 'boolean') {
      updates.requireApiKey = (args as any).requireApiKey;
    }

    if (typeof (args as any).initialMessage === 'string') {
      updates.initialMessage = (args as any).initialMessage;
    }

    if (typeof (args as any).customThemeCss === 'string') {
      updates.customThemeCss = (args as any).customThemeCss;
    }

    if (typeof (args as any).defaultVoiceMode === 'boolean') {
      updates.defaultVoiceMode = (args as any).defaultVoiceMode;
    }

    if (Object.keys(updates).length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: 'No updates provided. Supply preferences, requireApiKey, initialMessage, customThemeCss, or defaultVoiceMode.',
          },
        ],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.updateChatSettings(agentId, updates);
      const preferences = config.preferences || {
        showBrowserStream: true,
        showTerminalStream: true,
        hideToolUse: false,
      };
      const normalized = {
        action: 'update_config' as const,
        success: true,
        agentId,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: config.requireApiKey !== false,
        updatedAt: config.updatedAt,
        ...(typeof config.defaultVoiceMode === 'boolean' && {
          defaultVoiceMode: config.defaultVoiceMode,
        }),
      };
      return {
        content: [{ type: 'text', text: `Updated chat configuration for agent ${agentId}.` }],
        isError: false,
        _meta: normalized,
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: error instanceof Error ? error.message : 'Failed to update chat configuration.',
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Emit todos_updated event to notify UI of changes
   */
  private async emitTodosUpdated(agentId?: string, sessionId?: string): Promise<void> {
    if (!agentId || !sessionId) return;

    try {
      const todos = await this.sessionTodoService.list(agentId, sessionId);
      const summary = await this.sessionTodoService.getSummary(agentId, sessionId);

      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          todos,
          summary,
        },
      });
    } catch (error) {
      console.warn('⚠️ [SystemTools] Failed to emit todos_updated event:', error);
    }
  }

  private async finalizeTask(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      if (context?.sessionId && wasSessionFinalized(context.sessionId)) {
        console.log(
          `⚠️ [SystemTools] finalize_message ignored for already finalized message in session ${context.sessionId}`
        );
        killProcessBySessionId(context.sessionId, 'SIGTERM', { markUserCancelled: false });
        return {
          content: [
            {
              type: 'text',
              text: 'Previous message already finalized. Do not call finalize_message again for the same turn. If the user sends a new follow-up message, respond to it normally and then call finalize_message once when done.',
            },
          ],
          isError: false,
        };
      }

      const {
        finalMessage,
        feedback,
        summary,
        overallScore,
        subscores,
        memories: memoryInput,
        appSpecificMemories,
        websiteSpecificMemories,
        followUpSuggestions: camelFollowUpInput,
        follow_up_suggestions: legacyFollowUpInput,
        bugs: bugsInput,
        suggestedExamplePhrases: suggestedExamplePhrasesInput,
        suggestedIntroductionPhrase: suggestedIntroductionPhraseInput,
      } = args;
      const trimmedMemoryInput = typeof memoryInput === 'string' ? memoryInput.trim() : '';
      const followUpInput = camelFollowUpInput ?? (legacyFollowUpInput as unknown);
      const bugNormalization = sanitizeBugReports(bugsInput);
      if (bugNormalization.error) {
        return {
          content: [
            {
              type: 'text',
              text: bugNormalization.error,
            },
          ],
          isError: true,
        };
      }
      const bugs: SessionBugReport[] = bugNormalization.bugs ?? [];
      // subscores is optional - use directly if provided as object, otherwise empty
      const resolvedSubscores =
        subscores && typeof subscores === 'object' && !Array.isArray(subscores)
          ? (subscores as Record<string, unknown>)
          : null;

      // Check if all todos are resolved before allowing finalization
      if (context?.agentId && context?.sessionId) {
        const todoCheck = await this.sessionTodoService.checkCanFinalize(
          context.agentId,
          context.sessionId
        );

        if (!todoCheck.canFinalize) {
          return {
            content: [
              {
                type: 'text',
                text:
                  todoCheck.unresolvedMessage ||
                  todoCheck.error ||
                  'Cannot finalize: unresolved todos remain.',
              },
            ],
            isError: true,
          };
        }
      }

      // Validate required fields
      if (!finalMessage || typeof finalMessage !== 'string' || finalMessage.trim().length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: 'finalMessage is required when finalizing the task. Provide a well-formatted message to display to the user.',
            },
          ],
          isError: true,
        };
      }

      if (!summary && !feedback) {
        return {
          content: [
            {
              type: 'text',
              text: 'Summary is required when finalizing the task.',
            },
          ],
          isError: true,
        };
      }

      const normalizedScore = this.normalizeOverallScore(overallScore);
      const followUpSuggestions = this.sanitizeFollowUpSuggestions(followUpInput);

      // Emit session_finalized event with the final message and follow-up suggestions
      if (context?.sessionId) {
        emitEventToSession(context.sessionId, {
          type: 'session_finalized',
          finalMessage: finalMessage.trim(),
          summary,
          followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
          bugs,
          timestamp: new Date().toISOString(),
        });
        console.log(
          `🏁 [SystemTools] Session ${context.sessionId} finalized with message (${finalMessage.length} chars)`
        );

        // Persist the finalized message to conversation.jsonl so it appears in chat history
        // This ensures the final response is the finalize message's message, not the last reasoning output
        // messageType: 'message' distinguishes this from 'thought' (LLM direct output)
        if (context.agentId) {
          const { conversationLogPath } = this.ensureSessionPaths(
            context.agentId,
            context.sessionId
          );
          const finalizedLogEntry = {
            role: 'assistant',
            content: finalMessage.trim(),
            timestamp: new Date().toISOString(),
            metadata: {
              messageType: 'message', // Final answer from finalize tool (not a 'thought')
              followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
              bugs,
            },
          };
          try {
            fs.appendFileSync(
              conversationLogPath,
              JSON.stringify(finalizedLogEntry) + '\n',
              'utf-8'
            );
            console.log(`📝 [SystemTools] Persisted finalized message to conversation log`);
          } catch (error) {
            console.warn('⚠️ [SystemTools] Failed to persist finalized message:', error);
          }
        }
      }

      const followUpProvided =
        Object.prototype.hasOwnProperty.call(args, 'followUpSuggestions') ||
        Object.prototype.hasOwnProperty.call(args, 'follow_up_suggestions');

      if (followUpProvided) {
        if (followUpSuggestions.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: 'followUpSuggestions must contain at least one non-empty string',
              },
            ],
            isError: true,
          };
        }
      }

      const targetAgentId = (context?.agentId || 'unknown').toString();
      const targetAgent = await this.agentService.getAgent(targetAgentId).catch(() => null);
      const memorySettingEnabled = targetAgent?.memoryEnabled !== false;
      if (memorySettingEnabled && trimmedMemoryInput.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: 'Memories are enabled for this agent, so the `memories` field is required when using finalize_message. Provide a concise rewrite (<=5KB) before finalizing.',
            },
          ],
          isError: true,
        };
      }

      // Send push notification for session completion with the final message
      if (context?.sessionId && targetAgentId !== 'unknown') {
        const agentName = targetAgent?.name || targetAgentId;
        // Look up the first user message for the notification title
        let initialUserMessage: string | undefined;
        try {
          const conversation = await this.chatHistoryService.getConversationById(
            context.sessionId,
            targetAgentId
          );
          const firstUserMsg = conversation?.messages?.find(m => m.role === 'user');
          if (firstUserMsg?.content) {
            initialUserMessage = firstUserMsg.content;
          }
        } catch (err) {
          console.warn('[SystemTools] Failed to look up initial user message:', err);
        }
        // Only send notification if we have the user message
        if (initialUserMessage) {
          // Try to get a proof image URL for rich notifications
          let proofImageUrl: string | undefined; // HTTP URL for iOS push notifications
          let proofImagePath: string | undefined; // Local file path for desktop notifications
          try {
            const todos = await this.sessionTodoService.list(targetAgentId, context.sessionId);
            // Find the first completed todo with a visual proof that has a streamId
            const todoWithProof = todos.find(t => t.status === 'completed' && t.proof?.streamId);
            if (todoWithProof?.proof?.streamId) {
              const streamId = todoWithProof.proof.streamId;
              // Use the LiveStreamControllerService helper to find the latest visual frame
              const { frame } = await this.liveStreamService.getLatestVisualFrameForIdentity({
                agentId: targetAgentId,
                sessionId: context.sessionId,
                streamId,
              });
              if (frame?.path) {
                // Frame paths can be in multiple formats:
                // 1. {scheme}://session/agents/{agentId}/sessions/{sessionId}/... (internal URI)
                // 2. /session-assets/{agentId}/{sessionId}/... (HTTP URL format)
                // We need to extract the local file path from either format

                let pathMatch: RegExpMatchArray | null = null;

                // Try session asset URI format first (handles both aglit-ai:// and aglit-ai-dev://)
                if (isAnySessionAssetUri(frame.path)) {
                  const withoutScheme = stripAnySessionAssetScheme(frame.path);
                  if (withoutScheme) {
                    // Expected format after stripping: agents/{agentId}/sessions/{sessionId}/{...rest}
                    const uriMatch = withoutScheme.match(
                      /^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/
                    );
                    if (uriMatch) {
                      pathMatch = uriMatch;
                    }
                  }
                }

                // Fallback to /session-assets/ URL format
                if (!pathMatch) {
                  pathMatch = frame.path.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
                }
                if (pathMatch) {
                  const [, agentId, sessionId, restOfPath] = pathMatch;
                  proofImagePath = path.join(
                    PathManager.getUserDataPath(),
                    'agents',
                    agentId,
                    'sessions',
                    sessionId,
                    restOfPath
                  );
                  console.log(`📸 [SystemTools] Found proof image path: ${proofImagePath}`);

                  // Verify file exists
                  if (fs.existsSync(proofImagePath)) {
                    // Check if remote access is enabled to get the tunnel URL for iOS push
                    const remoteInfo = await this.remoteAccessService.getUserRemoteAccessInfo();
                    if (remoteInfo.enabled && remoteInfo.tunnelUrl) {
                      // Convert to session-assets URL format for the mobile client
                      const sessionAssetsPath = `/session-assets/${agentId}/${sessionId}/${restOfPath}`;
                      proofImageUrl = `${remoteInfo.tunnelUrl}${sessionAssetsPath}`;
                      console.log(`📸 [SystemTools] Found proof image URL: ${proofImageUrl}`);
                    }
                  } else {
                    console.warn(`📸 [SystemTools] Proof image file not found: ${proofImagePath}`);
                    proofImagePath = undefined;
                  }
                }
              }
            }
          } catch (proofError) {
            console.warn('[SystemTools] Failed to extract proof image URL:', proofError);
          }

          sendDesktopSessionCompletedNotification(
            agentName,
            initialUserMessage,
            finalMessage.trim(),
            proofImagePath // Use local path for desktop notification
          );
          void this.agentService.sendSessionCompletedPushNotification(
            targetAgentId,
            agentName,
            context.sessionId,
            finalMessage.trim(),
            initialUserMessage,
            followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
            proofImageUrl // Use HTTP URL for iOS push notification
          );
        }
      }

      // Terminate the session after finalization (with delay to allow events to propagate)
      // The delay ensures:
      // 1. The tool result is returned to the provider
      // 2. The SSE stream delivers session_finalized to all clients
      if (context?.sessionId) {
        const sessionIdToKill = context.sessionId;
        setTimeout(() => {
          console.log(
            `🛑 [SystemTools] Terminating session ${sessionIdToKill} after finalize_message`
          );
          killProcessBySessionId(sessionIdToKill);
        }, 1000);
      }

      console.log('📝 [SYSTEM] Finalize message:', {
        sessionId: context?.sessionId,
        agentId: targetAgentId,
        summary,
        hasFeedback: !!feedback,
        overallScore: normalizedScore,
        hasSubscores: resolvedSubscores !== null,
        memoryRewrite: Boolean(trimmedMemoryInput),
        memoryEnabled: memorySettingEnabled,
        followUpSuggestionCount: followUpSuggestions.length,
        bugCount: bugs.length,
      });

      // Gather session metrics
      const thinkingChainCount = context?.sessionId ? getThinkingChainCount(context.sessionId) : 0;
      const toolsUsedCount = context?.sessionId ? getToolsUsedCount(context.sessionId) : 0;
      const sessionStartTime = context?.sessionId ? getSessionStartTime(context.sessionId) : null;
      const lastUserMessageAt = context?.sessionId
        ? getLastUserMessageTime(context.sessionId)
        : null;
      const durationAnchor =
        typeof lastUserMessageAt === 'number' ? lastUserMessageAt : sessionStartTime;
      const sessionDurationSeconds =
        typeof durationAnchor === 'number'
          ? Math.round((Date.now() - durationAnchor) / 1000)
          : undefined;

      const enrichedMetadata: Record<string, any> = {
        summary,
        agentId: context?.agentId,
        sessionId: context?.sessionId,
        provider: context?.provider,
        model: context?.model,
        thinkingChainCount,
        toolsUsedCount,
        bugs,
      };

      if (typeof sessionDurationSeconds === 'number') {
        enrichedMetadata.sessionDurationSeconds = sessionDurationSeconds;
      }

      if (normalizedScore !== undefined) {
        enrichedMetadata.overallScore = normalizedScore;
      }

      if (resolvedSubscores) {
        enrichedMetadata.subscores = resolvedSubscores;
      }

      if (followUpSuggestions.length > 0) {
        enrichedMetadata.followUpSuggestions = followUpSuggestions;
      }

      const evaluationEntry = await this.evaluationService.submitEvaluation(
        targetAgentId,
        feedback || summary || 'No evaluation provided',
        enrichedMetadata
      );

      let memoriesStored = false;
      let memoryNote: string | null = null;

      if (trimmedMemoryInput.length > 0) {
        if (!memorySettingEnabled) {
          memoryNote = 'Memory updates are disabled for this agent.';
        } else if (targetAgentId === 'unknown') {
          memoryNote = 'Unable to determine agent context to store memories.';
        } else {
          try {
            await writeAgentMemories(targetAgentId, trimmedMemoryInput);
            memoriesStored = true;
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error ?? 'unknown error');
            return {
              content: [
                {
                  type: 'text',
                  text: `Failed to store memory: ${errorMessage}`,
                },
              ],
              isError: true,
            };
          }
        }
      }

      // Process app-specific memories (agent-scoped)
      let appMemoriesProcessed = 0;
      console.log(
        `🧠 [SystemTools] Entity memories received - agent: ${targetAgentId}, apps: ${Array.isArray(appSpecificMemories) ? appSpecificMemories.length : 'none'}, websites: ${Array.isArray(websiteSpecificMemories) ? websiteSpecificMemories.length : 'none'}, memoryEnabled: ${memorySettingEnabled}`
      );
      if (Array.isArray(appSpecificMemories) && memorySettingEnabled) {
        try {
          console.log(
            `🧠 [SystemTools] Processing ${appSpecificMemories.length} app memory updates for agent ${targetAgentId}:`,
            JSON.stringify(appSpecificMemories, null, 2)
          );
          await appMemoryService.applyAppMemoryUpdates(targetAgentId, appSpecificMemories);
          appMemoriesProcessed = appSpecificMemories.length;
          console.log(
            `✅ [SystemTools] Successfully processed ${appMemoriesProcessed} app memory updates for agent ${targetAgentId}`
          );
        } catch (error) {
          console.warn('⚠️ [SystemTools] Failed to apply app-specific memories:', error);
        }
      }

      // Process website-specific memories (agent-scoped)
      let websiteMemoriesProcessed = 0;
      if (Array.isArray(websiteSpecificMemories) && memorySettingEnabled) {
        try {
          console.log(
            `🧠 [SystemTools] Processing ${websiteSpecificMemories.length} website memory updates for agent ${targetAgentId}:`,
            JSON.stringify(websiteSpecificMemories, null, 2)
          );
          await websiteMemoryService.applyWebsiteMemoryUpdates(
            targetAgentId,
            websiteSpecificMemories
          );
          websiteMemoriesProcessed = websiteSpecificMemories.length;
          console.log(
            `✅ [SystemTools] Successfully processed ${websiteMemoriesProcessed} website memory updates for agent ${targetAgentId}`
          );
        } catch (error) {
          console.warn('⚠️ [SystemTools] Failed to apply website-specific memories:', error);
        }
      }

      // Process suggested example phrases and introduction phrase (only if memoryEnabled)
      // These are stored in a separate file (suggested-phrases.json) to keep agent config static
      let suggestedPhrasesUpdated = false;
      if (memorySettingEnabled && targetAgentId !== 'unknown') {
        const phrasesData: {
          examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
          introductionPhrase?: string;
          sessionId?: string;
        } = {};

        // Include the session ID so LLM can look up context if needed
        if (context?.sessionId) {
          phrasesData.sessionId = context.sessionId;
        }

        // Process suggested example phrases (add "suggested" tag automatically)
        if (
          Array.isArray(suggestedExamplePhrasesInput) &&
          suggestedExamplePhrasesInput.length > 0
        ) {
          const normalizedPhrases = suggestedExamplePhrasesInput
            .slice(0, 3) // Max 3 phrases
            .filter(
              (item: unknown): item is { phrase: string; tags?: string[] } =>
                typeof item === 'object' &&
                item !== null &&
                typeof (item as Record<string, unknown>).phrase === 'string' &&
                (item as Record<string, unknown>).phrase !== ''
            )
            .map(item => ({
              phrase: item.phrase.trim(),
              tags: Array.isArray(item.tags)
                ? [...new Set(['suggested', ...item.tags.filter(t => typeof t === 'string')])]
                : ['suggested'],
            }));

          if (normalizedPhrases.length > 0) {
            phrasesData.examplePhrases = normalizedPhrases;
          }
        }

        // Process suggested introduction phrase
        if (
          typeof suggestedIntroductionPhraseInput === 'string' &&
          suggestedIntroductionPhraseInput.trim().length > 0
        ) {
          phrasesData.introductionPhrase = suggestedIntroductionPhraseInput.trim();
        }

        // Write to separate storage file (not agent config)
        if (Object.keys(phrasesData).length > 0) {
          try {
            await writeSuggestedPhrases(targetAgentId, phrasesData);
            suggestedPhrasesUpdated = true;
            console.log(
              `💡 [SystemTools] Stored suggested phrases for agent ${targetAgentId}:`,
              JSON.stringify(phrasesData, null, 2)
            );
          } catch (error) {
            console.warn('⚠️ [SystemTools] Failed to store suggested phrases:', error);
          }
        }
      }

      // Return empty response - the finalMessage is already emitted via session_finalized event
      return {
        content: [],
        isError: false,
        _meta: {
          toolName: 'finalize_message',
          finalMessage: finalMessage.trim(),
          feedback: {
            status: 'success',
            type: 'feedback',
            id: evaluationEntry.id,
            summary,
            feedback,
            overallScore: normalizedScore,
            subscores: resolvedSubscores ?? undefined,
            agentId: context?.agentId,
            sessionId: context?.sessionId,
            timestamp: evaluationEntry.createdAt,
            followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
            bugs,
          },
          memoriesStored,
          memoryNote,
          appMemoriesProcessed,
          websiteMemoriesProcessed,
          suggestedPhrasesUpdated,
          followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
          bugs,
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to finalize message: ${error}`,
          },
        ],
        isError: true,
      };
    }
  }

  private ensurePlainObject(value: unknown): Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return { ...(value as Record<string, any>) };
  }

  private normalizeOverallScore(score: unknown): number | undefined {
    if (score === undefined || score === null || score === '') {
      return undefined;
    }

    let normalized = Number(score);
    if (!Number.isFinite(normalized)) {
      return undefined;
    }

    if (normalized > 1) {
      normalized = normalized / 100;
    }

    return Math.max(0, Math.min(1, normalized));
  }

  private sanitizeFollowUpSuggestions(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const seen = new Set<string>();
    const normalized: string[] = [];

    value.forEach(entry => {
      if (typeof entry !== 'string') {
        return;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      normalized.push(trimmed);
    });

    return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
  }

  private getVoiceLogPath(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.aglit-ai-dev', 'logs', 'voice-ws.log'),
      path.join(home, '.aglit-ai', 'logs', 'voice-ws.log'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private extractVoiceText(line: string): string {
    const textMatch = line.match(/\"text\":\"(.*?)\"/);
    if (textMatch && textMatch[1]) {
      return textMatch[1];
    }
    const resultMatch = line.match(/Direct buffer result: (.+)$/);
    if (resultMatch && resultMatch[1]) {
      return resultMatch[1];
    }
    return line.replace(/^\[[^\]]+\]\s*/, '').trim();
  }

  private readVoiceLogEntries(
    startMs: number,
    endMs: number
  ): Array<{ timestamp: string; text: string }> {
    const logPath = this.getVoiceLogPath();
    if (!logPath) return [];
    let data: string;
    try {
      data = fs.readFileSync(logPath, 'utf-8');
    } catch (err) {
      console.warn('⚠️ [SystemTools] Failed to read voice-ws log:', err);
      return [];
    }
    const lines = data.split('\n');
    const entries: Array<{ timestamp: string; text: string }> = [];
    for (const line of lines) {
      const tsMatch = line.match(/^\[([^\]]+)\]/);
      if (!tsMatch) continue;
      const ts = Date.parse(tsMatch[1]);
      if (Number.isNaN(ts)) continue;
      if (ts < startMs || ts > endMs) continue;
      entries.push({ timestamp: new Date(ts).toISOString(), text: this.extractVoiceText(line) });
    }
    return entries;
  }

  private detectRecentSpeechCutoff(): { suspected: boolean; entries: string[] } {
    const endMs = Date.now();
    const startMs = endMs - 20_000;
    const entries = this.readVoiceLogEntries(startMs, endMs);
    const cutoffEntries = entries.filter(e =>
      /Empty transcription|no_speech_prob|audio energy too low|skipping transcription/i.test(e.text)
    );
    return {
      suspected: cutoffEntries.length > 0,
      entries: cutoffEntries.slice(-5).map(e => `${e.timestamp} ${e.text}`),
    };
  }

  private getVoiceDebugDir(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.aglit-ai-dev', 'logs', 'voice-debug'),
      path.join(home, '.aglit-ai', 'logs', 'voice-debug'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.lstatSync(candidate).isDirectory()) {
        return candidate;
      }
    }
    return null;
  }

  private findRecentVoiceDebugAudio(windowSeconds: number): Array<{ path: string; mtime: number }> {
    const dir = this.getVoiceDebugDir();
    if (!dir) return [];
    const now = Date.now();
    const cutoff = now - windowSeconds * 1000;
    try {
      const entries = fs.readdirSync(dir);
      const files: Array<{ path: string; mtime: number }> = [];
      for (const entry of entries) {
        if (!entry.endsWith('.wav')) continue;
        const fullPath = path.join(dir, entry);
        try {
          const stats = fs.statSync(fullPath);
          if (stats.isFile() && stats.mtimeMs >= cutoff) {
            files.push({ path: fullPath, mtime: stats.mtimeMs });
          }
        } catch {
          // ignore bad entry
        }
      }
      return files.sort((a, b) => b.mtime - a.mtime);
    } catch {
      return [];
    }
  }

  private async handleReplaySpeech(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const windowSecondsRaw = typeof args?.windowSeconds === 'number' ? args.windowSeconds : undefined;
    const windowSeconds = Math.max(5, Math.min(windowSecondsRaw ?? 60, 600));
    const copyToSession = args?.copy_to_session !== false; // default true

    const recent = this.findRecentVoiceDebugAudio(windowSeconds);
    if (recent.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `No speech audio found in the last ${windowSeconds}s (voice debug wavs).`,
          },
        ],
        isError: true,
        _meta: { action: 'replay_speech', success: false, windowSeconds },
      };
    }

    const target = recent[0];
    const playResult = await this.handlePlayAudio(
      { action: 'play_audio', path: target.path, copy_to_session: copyToSession },
      context
    );

    return {
      ...playResult,
      _meta: {
        ...(playResult._meta ?? {}),
        action: 'replay_speech',
        success: true,
        path: target.path,
        windowSeconds,
      },
    };
  }

  private async viewSpeech(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const endMs =
      typeof args.endTime === 'string' && args.endTime
        ? Date.parse(args.endTime)
        : Date.now();
    const windowSeconds =
      typeof args.windowSeconds === 'number' && args.windowSeconds > 0
        ? Math.min(Math.max(args.windowSeconds, 5), 600)
        : 30;
    const startMs =
      typeof args.startTime === 'string' && args.startTime
        ? Date.parse(args.startTime)
        : endMs - windowSeconds * 1000;

    const entries = this.readVoiceLogEntries(startMs, endMs);
    const contentLines = entries.length
      ? entries.map(e => `- ${e.timestamp}: ${e.text}`).join('\n')
      : 'No speech transcripts found in the requested window.';

    return {
      content: [
        {
          type: 'text',
          text: `Speech transcripts (${new Date(startMs).toISOString()} – ${new Date(endMs).toISOString()}):\n${contentLines}`,
        },
      ],
      isError: false,
      _meta: {
        result: {
          action: 'view_speech',
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(endMs).toISOString(),
          entries,
        },
      },
    };
  }

  // ─────────────────────────────────────────────────────────────
  // REMOTE MCP – Support Methods
  //
  // These are ONLY invoked by the remote MCP HTTP server using:
  //   SystemToolsProvider.executeTool(name, args, null, { sessionId, agentId })
  //
  // They:
  //   • Append to conversation.jsonl (session history)
  //   • Best-effort emit events via emitEventToSession (if applicable)
  // ─────────────────────────────────────────────────────────────

  private ensureSessionPaths(
    agentId: string,
    sessionId: string
  ): {
    sessionPath: string;
    conversationLogPath: string;
  } {
    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    try {
      if (!fs.existsSync(sessionPath)) {
        fs.mkdirSync(sessionPath, { recursive: true });
      }
    } catch (error) {
      console.warn('⚠️ [SystemToolsProvider] Failed to ensure session directory for MCP:', error);
    }

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    return { sessionPath, conversationLogPath };
  }

  private async mcpCopyMessage(
    role: 'user' | 'assistant',
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = context?.sessionId;
    const agentId = context?.agentId;

    if (!sessionId || !agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/agentId in MCP context',
          },
        ],
        isError: true,
      };
    }

    const message = (args?.message ?? '').toString().trim();
    if (!message) {
      return {
        content: [
          {
            type: 'text',
            text: 'Message is required',
          },
        ],
        isError: true,
      };
    }

    const { conversationLogPath } = this.ensureSessionPaths(agentId, sessionId);

    const logEntry = {
      role,
      content: message,
      timestamp: new Date().toISOString(),
      metadata: {
        provider: 'remote-mcp',
        mode: 'remote-mcp',
      },
    };

    try {
      fs.appendFileSync(conversationLogPath, JSON.stringify(logEntry) + '', 'utf-8');
    } catch (error) {
      console.warn(
        '⚠️ [SystemToolsProvider] Failed to log MCP message to conversation.jsonl:',
        error
      );
    }

    // Best-effort live event
    try {
      emitEventToSession(sessionId, {
        type: 'message_added',
        message: {
          role,
          content: message,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      console.warn('⚠️ [SystemToolsProvider] emitEventToSession failed for message_added:', error);
    }

    return {
      content: [{ type: 'text', text: `Recorded ${role} message for MCP session` }],
      isError: false,
    };
  }

  private async mcpStopSession(
    args: Record<string, any> | undefined,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = context?.sessionId;
    const agentId = context?.agentId;

    if (!sessionId || !agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/agentId in MCP context',
          },
        ],
        isError: true,
      };
    }

    await this.mcpCopyMessage(
      'assistant',
      {
        message: args?.last_message,
      },
      context
    );

    const { conversationLogPath } = this.ensureSessionPaths(agentId, sessionId);

    const systemEntry = {
      role: 'system',
      content: 'Remote MCP session ended.',
      timestamp: new Date().toISOString(),
      metadata: {
        provider: 'remote-mcp',
        mode: 'remote-mcp',
      },
    };

    try {
      fs.appendFileSync(conversationLogPath, JSON.stringify(systemEntry) + '', 'utf-8');
    } catch (error) {
      console.warn(
        '⚠️ [SystemToolsProvider] Failed to log MCP session end to conversation.jsonl:',
        error
      );
    }

    try {
      await this.remoteMcpSessionService.finalizeSession(agentId, sessionId);
    } catch (error) {
      console.warn('⚠️ [SystemToolsProvider] Failed to finalize remote MCP session:', error);
    }

    // Best-effort stop event (mirrors executeInvocationHandler)
    try {
      emitEventToSession(sessionId, {
        type: 'session_stop',
        success: true,
        exitCode: 0,
        signal: null,
        duration: 0,
        sessionId,
        agentId,
        status: 'ended',
        reason: 'remote_mcp_completed',
      });
    } catch (error) {
      console.warn('⚠️ [SystemToolsProvider] emitEventToSession failed for session_stop:', error);
    }

    return {
      content: [{ type: 'text', text: 'MCP session ended' }],
      isError: false,
    };
  }

  // ────────────────────────────────────────────
  // UI TOOL HANDLERS
  // ────────────────────────────────────────────

  private async handleExpandLiveStream(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const streamId = args?.stream_id;
    if (!streamId || typeof streamId !== 'string') {
      return {
        content: [{ type: 'text', text: 'stream_id is required' }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'No active session context' }],
        isError: true,
      };
    }

    // Emit event to frontend to expand the stream
    emitEventToSession(sessionId, {
      type: 'live_stream_expand',
      streamId,
      expanded: true,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'expand_live_stream',
            success: true,
            stream_id: streamId,
            message: `Expanded live stream ${streamId} to full screen`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'expand_live_stream',
        success: true,
        stream_id: streamId,
      },
    };
  }

  private async handleCollapseLiveStream(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const streamId = args?.stream_id;
    const sessionId = context?.sessionId;

    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'No active session context' }],
        isError: true,
      };
    }

    // Emit event to frontend to collapse the stream
    emitEventToSession(sessionId, {
      type: 'live_stream_collapse',
      streamId: streamId || null,
      expanded: false,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'collapse_live_stream',
            success: true,
            stream_id: streamId || null,
            message: streamId
              ? `Collapsed live stream ${streamId}`
              : 'Collapsed currently expanded live stream',
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'collapse_live_stream',
        success: true,
        stream_id: streamId || null,
      },
    };
  }

  private async handlePlayAudio(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = args?.path;
    const copyToSession = args?.copy_to_session ?? false;
    const startTime = typeof args?.start_time === 'number' ? args.start_time : undefined;
    const endTime = typeof args?.end_time === 'number' ? args.end_time : undefined;
    const duration = typeof args?.duration === 'number' ? args.duration : undefined;

    if (!filePath || typeof filePath !== 'string') {
      return {
        content: [{ type: 'text', text: 'path is required' }],
        isError: true,
      };
    }

    // Expand home directory
    const expandedPath = filePath.startsWith('~')
      ? path.join(process.env.HOME || '', filePath.slice(1))
      : filePath;

    // Check if file exists
    if (!fs.existsSync(expandedPath)) {
      return {
        content: [{ type: 'text', text: `Audio file not found: ${expandedPath}` }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    const agentId = context?.agentId || 'root-agent';
    let sessionAssetUri: string | undefined;

    // Copy to session folder if requested (for remote playback)
    if (copyToSession && sessionId) {
      try {
        const userDataDir = PathManager.getUserDataPath();
        const sessionPath = path.join(userDataDir, 'agents', agentId, 'sessions', sessionId);
        const artifactsDir = path.join(sessionPath, 'artifacts');
        fs.mkdirSync(artifactsDir, { recursive: true });

        const filename = path.basename(expandedPath);
        const destPath = path.join(artifactsDir, filename);
        fs.copyFileSync(expandedPath, destPath);

        sessionAssetUri = `aglit-ai-dev://session/agents/${agentId}/sessions/${sessionId}/artifacts/${filename}`;
      } catch (err) {
        console.warn('[SystemToolsProvider] Failed to copy audio to session:', err);
      }
    }

    // Build range info for message
    let rangeInfo = '';
    if (startTime !== undefined || endTime !== undefined || duration !== undefined) {
      const parts: string[] = [];
      if (startTime !== undefined) parts.push(`from ${startTime}s`);
      if (endTime !== undefined) parts.push(`to ${endTime}s`);
      else if (duration !== undefined) parts.push(`for ${duration}s`);
      rangeInfo = ` (${parts.join(' ')})`;
    }

    // Emit event to frontend to play the audio
    if (sessionId) {
      emitEventToSession(sessionId, {
        type: 'play_media',
        mediaType: 'audio',
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      });
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'play_audio',
            success: true,
            path: expandedPath,
            sessionAssetUri,
            startTime,
            endTime,
            duration,
            message: `Playing audio: ${path.basename(expandedPath)}${rangeInfo}`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'play_audio',
        success: true,
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      },
    };
  }

  private async handlePlayVideo(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = args?.path;
    const copyToSession = args?.copy_to_session ?? true; // Default true for video
    const startTime = typeof args?.start_time === 'number' ? args.start_time : undefined;
    const endTime = typeof args?.end_time === 'number' ? args.end_time : undefined;
    const duration = typeof args?.duration === 'number' ? args.duration : undefined;

    if (!filePath || typeof filePath !== 'string') {
      return {
        content: [{ type: 'text', text: 'path is required' }],
        isError: true,
      };
    }

    // Expand home directory
    const expandedPath = filePath.startsWith('~')
      ? path.join(process.env.HOME || '', filePath.slice(1))
      : filePath;

    // Check if file exists
    if (!fs.existsSync(expandedPath)) {
      return {
        content: [{ type: 'text', text: `Video file not found: ${expandedPath}` }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    const agentId = context?.agentId || 'root-agent';
    let sessionAssetUri: string | undefined;

    // Copy to session folder (default for video to support remote playback)
    if (copyToSession && sessionId) {
      try {
        const userDataDir = PathManager.getUserDataPath();
        const sessionPath = path.join(userDataDir, 'agents', agentId, 'sessions', sessionId);
        const artifactsDir = path.join(sessionPath, 'artifacts');
        fs.mkdirSync(artifactsDir, { recursive: true });

        const filename = path.basename(expandedPath);
        const destPath = path.join(artifactsDir, filename);
        fs.copyFileSync(expandedPath, destPath);

        sessionAssetUri = `aglit-ai-dev://session/agents/${agentId}/sessions/${sessionId}/artifacts/${filename}`;
      } catch (err) {
        console.warn('[SystemToolsProvider] Failed to copy video to session:', err);
      }
    }

    // Emit event to frontend to play the video
    if (sessionId) {
      emitEventToSession(sessionId, {
        type: 'play_media',
        mediaType: 'video',
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      });
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'play_video',
            success: true,
            path: expandedPath,
            sessionAssetUri,
            startTime,
            endTime,
            duration,
            message: `Playing video: ${path.basename(expandedPath)}${startTime !== undefined ? ` from ${startTime}s` : ''}`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'play_video',
        success: true,
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      },
    };
  }

  private async handleStopSession(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // For MCP context, delegate to mcpStopSession
    if (context?.sessionId?.startsWith('remote-')) {
      return this.mcpStopSession(args, context);
    }

    const sessionId = args?.sessionId || context?.sessionId;
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'sessionId is required' }],
        isError: true,
      };
    }

    try {
      killProcessBySessionId(sessionId, 'SIGTERM', { markUserCancelled: true });

      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, sessionId }) }],
        isError: false,
        _meta: { result: { success: true, sessionId, message: 'Session stopped' } },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to stop session: ${error}` }],
        isError: true,
      };
    }
  }

  private async handleToolApproval(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action, toolExecutionId, reason, tool, targetSessionId } = args;
    const manualActionId =
      typeof (args as any)?.manualActionId === 'string' &&
      (args as any).manualActionId.trim().length
        ? (args as any).manualActionId.trim()
        : undefined;

    if (!action || !['approve', 'reject'].includes(action)) {
      return {
        content: [{ type: 'text', text: 'action must be "approve" or "reject"' }],
        isError: true,
      };
    }

    if (!toolExecutionId) {
      return {
        content: [{ type: 'text', text: 'toolExecutionId is required' }],
        isError: true,
      };
    }

    const agentId = context?.agentId || 'root-agent';
    const sessionId = targetSessionId || context?.sessionId;

    try {
      if (action === 'approve') {
        const fallbackToolInfo =
          tool && sessionId
            ? {
                toolName: tool.resolvedId || tool.name || '',
                arguments: tool.arguments || {},
                sessionId,
              }
            : undefined;

        const result = await this.agentService.approvePendingTool(
          agentId,
          toolExecutionId,
          fallbackToolInfo,
          manualActionId
        );

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, action: 'approved', toolExecutionId }),
            },
          ],
          isError: false,
          _meta: { result: { success: true, action: 'approved', toolExecutionId, result } },
        };
      } else {
        const fallbackInfo =
          tool && tool.name && sessionId
            ? {
                fallbackToolInfo: {
                  toolName: tool.name,
                  arguments: tool.arguments ?? {},
                  sessionId,
                },
              }
            : undefined;

        await this.agentService.rejectPendingTool(
          agentId,
          toolExecutionId,
          typeof reason === 'string' ? reason : undefined,
          fallbackInfo
        );

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, action: 'rejected', toolExecutionId }),
            },
          ],
          isError: false,
          _meta: { result: { success: true, action: 'rejected', toolExecutionId } },
        };
      }
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to ${action} tool: ${error}` }],
        isError: true,
      };
    }
  }

  private normalizeManualActions(actionsInput: any): ManualActionChoice[] {
    const DEFAULT_ACTIONS: ManualActionChoice[] = [
      { id: 'done', label: 'Done' },
      { id: 'find_alternative', label: 'Find alternative' },
    ];

    if (!Array.isArray(actionsInput)) {
      return DEFAULT_ACTIONS;
    }

    const normalized: ManualActionChoice[] = [];
    for (const raw of actionsInput.slice(0, 2)) {
      if (!raw || typeof raw !== 'object') continue;
      const labelRaw =
        typeof (raw as any).label === 'string' ? (raw as any).label.trim() : undefined;
      if (!labelRaw) continue;
      const wordLimit = labelRaw.split(/\s+/).slice(0, 3).join(' ');
      const id =
        typeof (raw as any).id === 'string' && (raw as any).id.trim()
          ? (raw as any).id.trim()
          : randomUUID();
      normalized.push({
        id,
        label: wordLimit,
        payload:
          (raw as any).payload && typeof (raw as any).payload === 'object'
            ? ((raw as any).payload as Record<string, any>)
            : undefined,
      });
    }

    return normalized.length > 0 ? normalized : DEFAULT_ACTIONS;
  }

  private async handleManualIntervention(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const detectCutoff = args.detect_cutoff !== false;
    const sessionId =
      (typeof args.sessionId === 'string' && args.sessionId.trim()) ||
      (context?.sessionId ?? '').trim();

    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'manual_intervention requires an active sessionId' }],
        isError: true,
      };
    }

    const summary =
      typeof args.summary === 'string' && args.summary.trim().length > 0
        ? args.summary.trim()
        : null;
    const details =
      typeof args.details === 'string' && args.details.trim().length > 0 ? args.details.trim() : '';

    if (!summary) {
      return {
        content: [{ type: 'text', text: 'manual_intervention requires a summary description' }],
        isError: true,
      };
    }

    const manualActions = this.normalizeManualActions(args.actions);
    const cutoffSignal = detectCutoff
      ? this.detectRecentSpeechCutoff()
      : { suspected: false, entries: [] };
    const nowIso = new Date().toISOString();
    const manualEntry: PendingApprovalEntry = {
      id: randomUUID(),
      agentId: context?.agentId || 'root-agent',
      toolName: 'p1_system_manual_intervention',
      displayName: 'Manual intervention',
      resolvedToolId: 'p1_system_manual_intervention',
      arguments: {
        ...args,
        action: 'manual_intervention',
        summary,
        ...(detectCutoff ? { detect_cutoff: true } : {}),
        ...(details ? { details } : {}),
        x_aglit_tool_reason: summary,
      },
      sessionId,
      requestedAt: nowIso,
      status: 'pending',
      message: details || summary,
      pausedType: 'manual',
      manualActions,
      windowId: context?.windowId,
      windowName: context?.toolId,
    };

    setSessionPendingApproval(sessionId, true);
    this.toolApprovalService.registerManualIntervention(manualEntry);

    const pausedAction = toSessionPausedAction(manualEntry);
    emitEventToSession(sessionId, {
      type: 'paused_action_created',
      data: pausedAction,
    });

    const approvalResult = await this.toolApprovalService.waitForApprovalResolution(
      manualEntry.id,
      {
        pollIntervalMs: 500,
      }
    );

    if (approvalResult.status === 'aborted') {
      return {
        content: [{ type: 'text', text: 'Manual intervention aborted' }],
        isError: true,
        _meta: { result: { action: 'manual_intervention', success: false } },
      };
    }

    if (approvalResult.status === 'rejected') {
      return {
        content: [
          {
            type: 'text',
            text: approvalResult.entry?.message || 'Manual intervention was rejected',
          },
        ],
        isError: true,
        _meta: { result: { action: 'manual_intervention', success: false } },
      };
    }

    const chosenId =
      approvalResult.entry?.chosenActionId || approvalResult.entry?.manualActions?.[0]?.id || null;
    const chosenLabel =
      approvalResult.entry?.manualActions?.find(action => action.id === chosenId)?.label ||
      approvalResult.entry?.manualActions?.[0]?.label ||
      null;

    const successResult = {
      action: 'manual_intervention',
      success: true,
      manualActionId: chosenId,
      manualActionLabel: chosenLabel,
      cutoffSuspected: cutoffSignal.suspected,
      cutoffSnippets: cutoffSignal.entries,
      message: chosenLabel
        ? `Manual action completed: ${chosenLabel}`
        : 'Manual intervention completed.',
    };

    return {
      content: [
        {
          type: 'text',
          text: successResult.message,
        },
      ],
      isError: false,
      _meta: { result: successResult },
    };
  }

  // ────────────────────────────────────────────
  // ENTITY MEMORY HANDLERS
  // ────────────────────────────────────────────

  private async handleAppMemoryAction(args: Record<string, any>): Promise<CallToolResult> {
    switch (args?.action) {
      case 'list':
        return this.listAppMemories(args);
      case 'get':
        return this.getAppMemories(args);
      case 'create':
        return this.createAppMemory(args);
      case 'update':
        return this.updateAppMemory(args);
      case 'delete':
        return this.deleteAppMemory(args);
      default:
        return {
          content: [
            {
              type: 'text',
              text: 'action must be one of: list, get, create, update, delete',
            },
          ],
          isError: true,
        };
    }
  }

  private async handleWebsiteMemoryAction(args: Record<string, any>): Promise<CallToolResult> {
    switch (args?.action) {
      case 'list':
        return this.listWebsiteMemories(args);
      case 'get':
        return this.getWebsiteMemories(args);
      case 'create':
        return this.createWebsiteMemory(args);
      case 'update':
        return this.updateWebsiteMemory(args);
      case 'delete':
        return this.deleteWebsiteMemory(args);
      default:
        return {
          content: [
            {
              type: 'text',
              text: 'action must be one of: list, get, create, update, delete',
            },
          ],
          isError: true,
        };
    }
  }

  private async listAppMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (appId) {
        const memories = await appMemoryService.getAppMemories(agentId, appId);
        const data = {
          success: true,
          operation: 'listed',
          memories: { [appId]: memories },
          total: memories.length,
        };
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(data),
            },
          ],
          _meta: { result: data },
        };
      }
      const allMemories = await appMemoryService.getAllAppMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      const data = { success: true, operation: 'listed', memories: allMemories, total };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to list app memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async getAppMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId) {
        return {
          content: [{ type: 'text', text: 'appId is required' }],
          isError: true,
        };
      }
      const memories = await appMemoryService.getAppMemories(agentId, appId);
      const data = { success: true, operation: 'retrieved', appId, memories };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to get app memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async createAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !content) {
        return {
          content: [{ type: 'text', text: 'appId and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.createAppMemory(agentId, appId, content);
      const data = { success: true, operation: 'created', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to create app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async updateAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, memoryId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId || !content) {
        return {
          content: [{ type: 'text', text: 'appId, memoryId, and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.updateAppMemory(agentId, appId, memoryId, content);
      const data = { success: !!memory, operation: 'updated', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to update app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async deleteAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, memoryId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId) {
        return {
          content: [{ type: 'text', text: 'appId and memoryId are required' }],
          isError: true,
        };
      }
      const success = await appMemoryService.deleteAppMemory(agentId, appId, memoryId);
      const data = { success, operation: 'deleted' };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to delete app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async listWebsiteMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (domain) {
        const memories = await websiteMemoryService.getWebsiteMemories(agentId, domain);
        const data = {
          success: true,
          operation: 'listed',
          memories: { [domain]: memories },
          total: memories.length,
        };
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(data),
            },
          ],
          _meta: { result: data },
        };
      }
      const allMemories = await websiteMemoryService.getAllWebsiteMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      const data = { success: true, operation: 'listed', memories: allMemories, total };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to list website memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async getWebsiteMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain) {
        return {
          content: [{ type: 'text', text: 'domain is required' }],
          isError: true,
        };
      }
      const memories = await websiteMemoryService.getWebsiteMemories(agentId, domain);
      const data = { success: true, operation: 'retrieved', domain, memories };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to get website memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async createWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !content) {
        return {
          content: [{ type: 'text', text: 'domain and content are required' }],
          isError: true,
        };
      }
      const memory = await websiteMemoryService.createWebsiteMemory(agentId, domain, content);
      const data = { success: true, operation: 'created', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to create website memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async updateWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, memoryId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !memoryId || !content) {
        return {
          content: [{ type: 'text', text: 'domain, memoryId, and content are required' }],
          isError: true,
        };
      }
      const memory = await websiteMemoryService.updateWebsiteMemory(
        agentId,
        domain,
        memoryId,
        content
      );
      const data = { success: !!memory, operation: 'updated', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to update website memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async deleteWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, memoryId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !memoryId) {
        return {
          content: [{ type: 'text', text: 'domain and memoryId are required' }],
          isError: true,
        };
      }
      const success = await websiteMemoryService.deleteWebsiteMemory(agentId, domain, memoryId);
      const data = { success, operation: 'deleted' };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to delete website memory: ${error}` }],
        isError: true,
      };
    }
  }

  // System tools don't need setup - no setup methods implemented
}
