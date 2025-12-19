/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import {
  CallToolResult,
  ExtendedJSONSchema,
  P1SystemCompareAgentVersionsInput,
  P1SystemDeleteAgentInput,
  P1SystemGetAgentVersionInput,
  P1SystemGetAgentVersionsInput,
  P1SystemImportAgentInput,
  P1SystemPreviewAgentInput,
  SessionBugReport,
  sanitizeBugReports,
  TOOL_SCHEMAS,
  getToolSchema,
} from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { PathManager } from '../../../../utils/path-manager';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { AgentSyncService } from '../../../default/agent-sync-service';
import { readAgentMemories, writeAgentMemories } from '../../../agent/agent-memory-storage';
import * as appMemoryService from '../../../memory/app-memory-service';
import * as websiteMemoryService from '../../../memory/website-memory-service';
import { buildSystemPromptWithAssets } from '../../../agent/agent-system-prompt-service';
import { EvaluationStorageService } from '../../../agent/evaluation-storage-service';
import { ChatHistoryService } from '../../../chat/chat-history-service';
import {
  ChatOrchestratorService,
  emitEventToSession,
  getThinkingChainCount,
  getToolsUsedCount,
  killProcessBySessionId,
  sendDesktopSessionCompletedNotification,
  wasSessionFinalized,
} from '../../../chat/chat-orchestrator-service';
import { SessionTodoService } from '../../../chat/session-todo-service';
import { SessionManager } from '../../../core/session-manager';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../../../live-stream/stream-state-repository';
import { RemoteMcpSessionService } from '../../../remote/remote-mcp-session-service';
import { TaskService } from '../../../task/task-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import type { ToolsProviderService } from '../../tools-provider-service';
import { BaseTool } from '../base-tool';
import { ApiKeyService } from '../../../auth/api-key-service';
import { RemoteAccessService } from '../../../remote/remote-access-service';
import { AddTodosTool } from './tools/add-todos';
import { CompareAgentVersionsTool } from './tools/compare-agent-versions-tool';
import { CreateApiKeyTool } from './tools/create-api-key-tool';
import { CreateChatTool } from './tools/create-chat-tool';
import { CreateChatsTool } from './tools/create-chats-tool';
import { CreateOrUpdateTaskTool } from './tools/create-or-update-task';
import { DeleteAgentTool } from './tools/delete-agent-tool';
import { DeleteTaskTool } from './tools/delete-task-tool';
import { ExecuteToolTool } from './tools/execute-tool';
import { ExecuteToolsTool } from './tools/execute-tools';
import { GetAgentVersionTool } from './tools/get-agent-version-tool';
import { GetAgentVersionsTool } from './tools/get-agent-versions-tool';
import { ImportAgentTool } from './tools/import-agent-tool';
import { ListTasksTool } from './tools/list-tasks-tool';
import { ListToolNamesTool } from './tools/list-tool-names';
import { MarkTodoDoneTool } from './tools/mark-todo-done';
import { PreviewAgentTool } from './tools/preview-agent-tool';
import { PublishLocalAgentTool } from './tools/publish-local-agent-tool';
import { PublishPublicChatTool } from './tools/publish-public-chat-tool';
import { SpeakTool } from './tools/speak-tool';
import { SendFollowUpChatTool } from './tools/send-follow-up-chat-tool';
import { UnpublishLocalAgentTool } from './tools/unpublish-local-agent-tool';
import { UnpublishPublicChatTool } from './tools/unpublish-public-chat-tool';
import { UpdateSystemTool } from './tools/update-system-tool';
import { ViewChatTool } from './tools/view-chat-tool';
import { ViewLiveStreamsTool } from './tools/view-live-streams-tool';
import { ViewTaskTool } from './tools/view-task-tool';
import { ViewTodosTool } from './tools/view-todos';
import { WaitTool } from './tools/wait-tool';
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
  private executeToolTool: ExecuteToolTool;
  private executeToolsTool: ExecuteToolsTool;
  private speakTool: SpeakTool;
  private waitTool: WaitTool;
  private viewChatTool: ViewChatTool;
  private sendFollowUpChatTool: SendFollowUpChatTool;
  private updateSystemTool: UpdateSystemTool;
  // Todo tools
  private addTodosTool: AddTodosTool;
  private markTodoDoneTool: MarkTodoDoneTool;
  private viewTodosTool: ViewTodosTool;
  private viewLiveStreamsTool: ViewLiveStreamsTool;

  // Builder tools (for creating/managing agents, tools, tasks, chats)
  private createChatTool: CreateChatTool;
  private createChatsTool: CreateChatsTool;
  private listTasksTool: ListTasksTool;
  private viewTaskTool: ViewTaskTool;
  private createOrUpdateTaskTool: CreateOrUpdateTaskTool;
  private deleteTaskTool: DeleteTaskTool;

  // Remote access tools
  private publishPublicChatTool: PublishPublicChatTool;
  private unpublishPublicChatTool: UnpublishPublicChatTool;
  private publishLocalAgentTool: PublishLocalAgentTool;
  private unpublishLocalAgentTool: UnpublishLocalAgentTool;
  private createApiKeyTool: CreateApiKeyTool;

  // Agent management tools
  private deleteAgentTool: DeleteAgentTool;
  private importAgentTool: ImportAgentTool;
  private previewAgentTool: PreviewAgentTool;
  private getAgentVersionsTool: GetAgentVersionsTool;
  private getAgentVersionTool: GetAgentVersionTool;
  private compareAgentVersionsTool: CompareAgentVersionsTool;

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
    @inject(ChatHistoryService) private readonly chatHistoryService: ChatHistoryService,
    @inject(SessionTodoService) private readonly sessionTodoService: SessionTodoService,
    @inject('RemoteAccessService') private readonly remoteAccessService: RemoteAccessService,
    @inject(ApiKeyService) private readonly apiKeyService: ApiKeyService,
    @inject(AgentSyncService) private readonly agentSyncService: AgentSyncService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamService: LiveStreamControllerService
  ) {
    // System runtime tools
    this.listToolsTool = new ListToolNamesTool();
    this.executeToolTool = new ExecuteToolTool();
    this.executeToolsTool = new ExecuteToolsTool();
    this.speakTool = new SpeakTool();
    this.waitTool = new WaitTool();
    this.viewChatTool = new ViewChatTool();
    this.viewLiveStreamsTool = new ViewLiveStreamsTool(this.streamStateRepository);
    this.updateSystemTool = new UpdateSystemTool();
    this.sendFollowUpChatTool = new SendFollowUpChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator
    );
    // Todo tools
    this.addTodosTool = new AddTodosTool(this.sessionTodoService);
    this.markTodoDoneTool = new MarkTodoDoneTool(
      this.sessionTodoService,
      this.chatHistoryService
    );
    this.viewTodosTool = new ViewTodosTool(this.sessionTodoService);

    // Builder tools
    this.createChatTool = new CreateChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator
    );
    this.createChatsTool = new CreateChatsTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator
    );
    this.listTasksTool = new ListTasksTool(this.taskService);
    this.viewTaskTool = new ViewTaskTool(this.taskService);
    this.createOrUpdateTaskTool = new CreateOrUpdateTaskTool(this.taskService);
    this.deleteTaskTool = new DeleteTaskTool(this.taskService);

    // Remote access tools
    this.publishPublicChatTool = new PublishPublicChatTool(this.remoteAccessService);
    this.unpublishPublicChatTool = new UnpublishPublicChatTool(this.remoteAccessService);
    this.publishLocalAgentTool = new PublishLocalAgentTool(this.agentSyncService);
    this.unpublishLocalAgentTool = new UnpublishLocalAgentTool(this.agentSyncService);
    this.createApiKeyTool = new CreateApiKeyTool(this.apiKeyService);

    // Agent management tools
    this.deleteAgentTool = new DeleteAgentTool(this.agentService, this.remoteAccessService);
    this.importAgentTool = new ImportAgentTool(this.agentSyncService);
    this.previewAgentTool = new PreviewAgentTool(this.agentSyncService);
    this.getAgentVersionsTool = new GetAgentVersionsTool(this.agentService);
    this.getAgentVersionTool = new GetAgentVersionTool(this.agentService);
    this.compareAgentVersionsTool = new CompareAgentVersionsTool(this.agentService);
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
    // System runtime tools (these are the core tools agents use at runtime)
    const systemRuntimeTools = [
      this.listToolsTool,
      this.executeToolTool,
      this.executeToolsTool,
      this.speakTool,
      this.waitTool,
      this.viewChatTool,
      this.viewLiveStreamsTool,
      this.sendFollowUpChatTool,
      this.updateSystemTool,
    ].map(tool => this.toProviderTool(tool));

    // Builder tools (for creating/managing things) - categorized as 'Builder'
    const taskTools = [
      this.listTasksTool,
      this.viewTaskTool,
      this.createOrUpdateTaskTool,
      this.deleteTaskTool,
    ].map(tool => ({
      ...this.toProviderTool(tool),
      categories: ['Builder'],
    }));

    // Get finalize tool schema from generated types (uses YAML as source of truth)
    const finalizeSchema = TOOL_SCHEMAS['p1_system_finalize_message'];
    const finalizeTool: ProviderTool = {
      id: 'p1_system_finalize_message',
      name: 'p1_system_finalize_message',
      description:
        'Wrap up the conversation by submitting evaluation feedback and providing an updated memory summary. Call this after your final user response and include a concise summary, optional feedback, any memory rewrite (<=5KB), and a `bugs` array describing session issues (use [] if none). When reporting bugs include name, description, date, and stacktrace gathered from system logs (e.g., ~/Library/Logs/@aglit-ai/desktop-app/main.log or mcp-stdio.log), and strip ALL PII or sensitive data from both the description and the log snippet before submitting. If this agent has memory enabled, the `memories` field is required and finalize_message will fail if you omit it. CRITICAL: You must always use this tool as your final action. CRITICAL: summary, feedback, bugs, and subscores MUST NEVER INCLUDE PII OR SENSITIVE INFORMATION!',
      shortDescription: 'Finalize message with evaluation and memory rewrite',
      categories: ['System'],
      providerId: 'p1',
      providerType: 'p1',
      providerName: 'system',
      inputSchema: this.ensureObjectSchema(finalizeSchema.inputSchema as ExtendedJSONSchema),
      outputSchema: this.ensureObjectSchema(finalizeSchema.outputSchema as ExtendedJSONSchema),
    };

    // Todo tools (system runtime)
    const todoTools = [this.addTodosTool, this.markTodoDoneTool, this.viewTodosTool].map(tool =>
      this.toProviderTool(tool)
    );

    // Builder tools for creating chats
    const chatBuilderTools = [
      { ...this.toProviderTool(this.createChatTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.createChatsTool), categories: ['Builder'] },
    ];

    // Remote access tools
    const remoteAccessTools = [
      { ...this.toProviderTool(this.publishPublicChatTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.unpublishPublicChatTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.publishLocalAgentTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.unpublishLocalAgentTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.createApiKeyTool), categories: ['Builder', 'System'] },
    ];

    // Agent management tools
    const agentManagementTools = [
      { ...this.toProviderTool(this.deleteAgentTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.importAgentTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.previewAgentTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.getAgentVersionsTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.getAgentVersionTool), categories: ['Builder', 'System'] },
      { ...this.toProviderTool(this.compareAgentVersionsTool), categories: ['Builder', 'System'] },
    ];

    // Entity memory tools (app and website memories) - agent-scoped
    const memoryTools: ProviderTool[] = [
      // App memory tools
      {
        id: 'p1_system_list_app_memories',
        name: 'p1_system_list_app_memories',
        description: 'List all app memories for an agent, optionally filtered by app ID',
        shortDescription: 'List app memories',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID to list memories for' },
            appId: { type: 'string', description: 'Optional app bundle ID to filter by' },
          },
          required: ['agentId'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            memories: { type: 'object' },
            total: { type: 'integer' },
          },
        },
      },
      {
        id: 'p1_system_get_app_memories',
        name: 'p1_system_get_app_memories',
        description: 'Get all memories for a specific app within an agent',
        shortDescription: 'Get app memories',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            appId: { type: 'string', description: 'Bundle ID of the application' },
          },
          required: ['agentId', 'appId'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            appId: { type: 'string' },
            memories: { type: 'array' },
          },
        },
      },
      {
        id: 'p1_system_create_app_memory',
        name: 'p1_system_create_app_memory',
        description: 'Create a new memory for an app within an agent',
        shortDescription: 'Create app memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            appId: { type: 'string', description: 'Bundle ID of the application' },
            content: { type: 'string', description: 'Memory content' },
          },
          required: ['agentId', 'appId', 'content'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            memory: { type: 'object' },
          },
        },
      },
      {
        id: 'p1_system_update_app_memory',
        name: 'p1_system_update_app_memory',
        description: 'Update an existing app memory within an agent',
        shortDescription: 'Update app memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            appId: { type: 'string', description: 'Bundle ID of the application' },
            memoryId: { type: 'string', description: 'ID of the memory to update' },
            content: { type: 'string', description: 'New memory content' },
          },
          required: ['agentId', 'appId', 'memoryId', 'content'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            memory: { type: 'object' },
          },
        },
      },
      {
        id: 'p1_system_delete_app_memory',
        name: 'p1_system_delete_app_memory',
        description: 'Delete an app memory within an agent',
        shortDescription: 'Delete app memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            appId: { type: 'string', description: 'Bundle ID of the application' },
            memoryId: { type: 'string', description: 'ID of the memory to delete' },
          },
          required: ['agentId', 'appId', 'memoryId'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
          },
        },
      },
      // Website memory tools
      {
        id: 'p1_system_list_website_memories',
        name: 'p1_system_list_website_memories',
        description: 'List all website memories for an agent, optionally filtered by domain',
        shortDescription: 'List website memories',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID to list memories for' },
            domain: { type: 'string', description: 'Optional domain to filter by' },
          },
          required: ['agentId'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            memories: { type: 'object' },
            total: { type: 'integer' },
          },
        },
      },
      {
        id: 'p1_system_get_website_memories',
        name: 'p1_system_get_website_memories',
        description: 'Get all memories for a specific website domain within an agent',
        shortDescription: 'Get website memories',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            domain: { type: 'string', description: 'Domain name (e.g., "github.com")' },
          },
          required: ['agentId', 'domain'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            domain: { type: 'string' },
            memories: { type: 'array' },
          },
        },
      },
      {
        id: 'p1_system_create_website_memory',
        name: 'p1_system_create_website_memory',
        description: 'Create a new memory for a website domain within an agent',
        shortDescription: 'Create website memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            domain: { type: 'string', description: 'Domain name' },
            content: { type: 'string', description: 'Memory content' },
          },
          required: ['agentId', 'domain', 'content'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            memory: { type: 'object' },
          },
        },
      },
      {
        id: 'p1_system_update_website_memory',
        name: 'p1_system_update_website_memory',
        description: 'Update an existing website memory within an agent',
        shortDescription: 'Update website memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            domain: { type: 'string', description: 'Domain name' },
            memoryId: { type: 'string', description: 'ID of the memory to update' },
            content: { type: 'string', description: 'New memory content' },
          },
          required: ['agentId', 'domain', 'memoryId', 'content'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            memory: { type: 'object' },
          },
        },
      },
      {
        id: 'p1_system_delete_website_memory',
        name: 'p1_system_delete_website_memory',
        description: 'Delete a website memory within an agent',
        shortDescription: 'Delete website memory',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string', description: 'Agent ID' },
            domain: { type: 'string', description: 'Domain name' },
            memoryId: { type: 'string', description: 'ID of the memory to delete' },
          },
          required: ['agentId', 'domain', 'memoryId'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
          },
        },
      },
    ];

    const tools: ProviderTool[] = [
      // System runtime tools first
      ...systemRuntimeTools,
      ...todoTools,
      finalizeTool,
      // Builder tools
      ...taskTools,
      ...chatBuilderTools,
      ...remoteAccessTools,
      ...agentManagementTools,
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

      case 'p1_system_execute_tool':
        return this.executeToolTool.execute(args, context);

      case 'p1_system_execute_tools':
        return this.executeToolsTool.execute(args, context);

      case 'p1_system_get_system_prompt':
        return this.getSystemPrompt(args, context);

      case 'p1_system_finalize_message':
        return this.finalizeTask(args, context);

      case 'conversation_complete': // Legacy alias
      case 'submit_feedback': // Legacy alias
        return this.finalizeTask(args, context);

      // ────────────────────────────────────────────
      // BUILDER TOOLS
      // ────────────────────────────────────────────
      case 'p1_system_list_tasks':
        return this.listTasksTool.execute(args, context);

      case 'p1_system_view_task':
        return this.viewTaskTool.execute(args, context);

      case 'p1_system_create_or_update_task':
        return this.createOrUpdateTaskTool.execute(args, context);

      case 'p1_system_delete_task':
        return this.deleteTaskTool.execute(args, context);

      case 'p1_system_speak':
        return this.speakTool.execute(args, context);

      case 'p1_system_create_chat':
        return this.createChatTool.execute(args, context);
      case 'p1_system_create_chats':
        return this.createChatsTool.execute(args, context);

      case 'p1_system_send_follow_up_chat':
        return this.sendFollowUpChatTool.execute(args, context);

      case 'p1_system_wait':
        return this.waitTool.execute(args, context);
      case 'p1_system_view_chat':
        return this.viewChatTool.execute(args, context);
      case 'p1_system_update_system':
        return this.updateSystemTool.execute(args, context);

      // ────────────────────────────────────────────
      // TODO TOOLS
      // ────────────────────────────────────────────
      case 'p1_system_add_todos': {
        const result = await this.addTodosTool.execute(args, context);
        // Emit event to update UI
        if (context?.sessionId) {
          void this.emitTodosUpdated(context.agentId, context.sessionId);
        }
        return result;
      }

      case 'p1_system_mark_todo_done': {
        const result = await this.markTodoDoneTool.execute(args, context);
        // Emit event to update UI
        if (context?.sessionId) {
          void this.emitTodosUpdated(context.agentId, context.sessionId);
        }
        return result;
      }

      case 'p1_system_view_todos':
        return this.viewTodosTool.execute(args, context);

      // ────────────────────────────────────────────
      // REMOTE ACCESS TOOLS
      // ────────────────────────────────────────────
      case 'p1_system_publish_public_chat':
        return this.publishPublicChatTool.execute(args, context);

      case 'p1_system_unpublish_public_chat':
        return this.unpublishPublicChatTool.execute(args, context);

      case 'p1_system_create_api_key':
        return this.createApiKeyTool.execute(args, context);

      case 'p1_system_publish_local_agent':
        return this.publishLocalAgentTool.execute(args, context);

      case 'p1_system_unpublish_local_agent':
        return this.unpublishLocalAgentTool.execute(args, context);

      // ────────────────────────────────────────────
      // AGENT MANAGEMENT TOOLS
      // ────────────────────────────────────────────
      case 'p1_system_delete_agent':
        return this.deleteAgentTool.execute(args as P1SystemDeleteAgentInput, context);

      case 'p1_system_import_agent':
        return this.importAgentTool.execute(args as P1SystemImportAgentInput, context);

      case 'p1_system_preview_agent':
        return this.previewAgentTool.execute(args as P1SystemPreviewAgentInput, context);

      case 'p1_system_get_agent_versions':
        return this.getAgentVersionsTool.execute(args as P1SystemGetAgentVersionsInput, context);

      case 'p1_system_get_agent_version':
        return this.getAgentVersionTool.execute(args as P1SystemGetAgentVersionInput, context);

      case 'p1_system_compare_agent_versions':
        return this.compareAgentVersionsTool.execute(
          args as P1SystemCompareAgentVersionsInput,
          context
        );

      // ────────────────────────────────────────────
      // ENTITY MEMORY TOOLS
      // ────────────────────────────────────────────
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
        return this.mcpStopSession(args, context);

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
                // 1. aglit-ai://session/agents/{agentId}/sessions/{sessionId}/... (internal URI)
                // 2. /session-assets/{agentId}/{sessionId}/... (HTTP URL format)
                // We need to extract the local file path from either format

                // Try aglit-ai:// URI format first (most common for live stream frames)
                const aglitMatch = frame.path.match(
                  /^aglit-ai:\/\/session\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/
                );
                // Fallback to /session-assets/ URL format
                const sessionAssetsMatch = frame.path.match(
                  /^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/
                );

                const pathMatch = aglitMatch || sessionAssetsMatch;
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
  // ENTITY MEMORY HANDLERS
  // ────────────────────────────────────────────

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
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ memories: { [appId]: memories }, total: memories.length }),
            },
          ],
        };
      }
      const allMemories = await appMemoryService.getAllAppMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      return {
        content: [{ type: 'text', text: JSON.stringify({ memories: allMemories, total }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ appId, memories }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, memory }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: !!memory, memory }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success }) }],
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
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ memories: { [domain]: memories }, total: memories.length }),
            },
          ],
        };
      }
      const allMemories = await websiteMemoryService.getAllWebsiteMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      return {
        content: [{ type: 'text', text: JSON.stringify({ memories: allMemories, total }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ domain, memories }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, memory }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: !!memory, memory }) }],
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
      return {
        content: [{ type: 'text', text: JSON.stringify({ success }) }],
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
