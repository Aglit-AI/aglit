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
} from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { PathManager } from '../../../../utils/path-manager';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { AgentSyncService } from '../../../default/agent-sync-service';
import { readAgentMemories, writeAgentMemories } from '../../../agent/agent-memory-storage';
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
    @inject(TaskService) private readonly taskService: TaskService,
    @inject(ChatHistoryService) private readonly chatHistoryService: ChatHistoryService,
    @inject(SessionTodoService) private readonly sessionTodoService: SessionTodoService,
    @inject('RemoteAccessService') private readonly remoteAccessService: RemoteAccessService,
    @inject(ApiKeyService) private readonly apiKeyService: ApiKeyService,
    @inject(AgentSyncService) private readonly agentSyncService: AgentSyncService
  ) {
    // System runtime tools
    this.listToolsTool = new ListToolNamesTool();
    this.executeToolTool = new ExecuteToolTool();
    this.executeToolsTool = new ExecuteToolsTool();
    this.speakTool = new SpeakTool();
    this.waitTool = new WaitTool();
    this.viewChatTool = new ViewChatTool();
    this.updateSystemTool = new UpdateSystemTool();
    this.sendFollowUpChatTool = new SendFollowUpChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator
    );
    // Todo tools
    this.addTodosTool = new AddTodosTool(this.sessionTodoService);
    this.markTodoDoneTool = new MarkTodoDoneTool(this.sessionTodoService);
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
      inputSchema: {
        type: 'object',
        properties: {
          finalMessage: {
            type: 'string',
            description:
              'The final message to display to the user. This is the complete response that will be shown when the session ends. Should be a well-formatted summary of the work done, any results, and next steps.',
          },
          summary: {
            type: 'string',
            description:
              'Brief summary of what was accomplished or attempted. If the task failed, summarize the blockers you encountered.',
          },
          feedback: {
            type: 'string',
            description:
              'Detailed notes about what worked, what failed, and how the experience could improve.',
          },
          overallScore: {
            type: 'number',
            description:
              'Overall score between 0-100 based on how well you were able to accomplish the task. If you did not have the sufficient tools, permissions, or had a constraint, mark the score lower.',
          },
          subscores: {
            type: 'object',
            description:
              'Optional subscores (accuracy, completeness, etc.) with values between 0-1 or 0-100.',
            additionalProperties: true,
          },
          memories: {
            type: 'string',
            description:
              'Rewrite of the agent’s memory (max 5KB). Mention session IDs, reused assets, or lessons so future sessions can refer back to them. Ideally structure it by today, week, month, year, and lifetime.',
          },
          followUpSuggestions: {
            type: 'array',
            description:
              'Optional list of follow-up questions (1-6 items) that the user can ask after finalization.',
            minItems: 1,
            maxItems: MAX_FOLLOW_UP_SUGGESTIONS,
            items: {
              type: 'string',
              description: 'Short, actionable suggestion (e.g., "Open the PR for review").',
            },
          },
          bugs: {
            type: 'array',
            description:
              'Required bug reports array (supply [] when none). Each entry must include a name, description, ISO-8601 date string, and stacktrace pulled from the relevant system logs.',
            items: {
              type: 'object',
              required: ['name', 'description', 'date', 'stacktrace'],
              properties: {
                name: {
                  type: 'string',
                  description: 'Short bug title (e.g., "Tool execution timeout").',
                },
                description: {
                  type: 'string',
                  description: 'Detailed explanation of the issue and observed impact.',
                },
                date: {
                  type: 'string',
                  description: 'ISO-8601 timestamp describing when the bug occurred.',
                },
                stacktrace: {
                  type: 'string',
                  description:
                    'Captured stacktrace or relevant log snippet from system logs for debugging.',
                },
              },
            },
          },
        },
        required: [
          'finalMessage',
          'summary',
          'feedback',
          'overallScore',
          'followUpSuggestions',
          'bugs',
        ],
      },
      outputSchema: {
        type: 'object',
        properties: {},
      },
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
    const inputSchema = this.ensureObjectSchema(tool.inputSchema);
    const outputSchema = tool.outputSchema ? this.ensureObjectSchema(tool.outputSchema) : undefined;

    const { providerType, providerName } = deriveProviderMetadata(tool.id);

    return {
      id: tool.id,
      name: tool.name,
      displayName: tool.displayName,
      description: tool.description,
      shortDescription: (tool as any).shortDescription || tool.description,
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
          sendDesktopSessionCompletedNotification(
            agentName,
            initialUserMessage,
            finalMessage.trim()
          );
          void this.agentService.sendSessionCompletedPushNotification(
            targetAgentId,
            agentName,
            context.sessionId,
            finalMessage.trim(),
            initialUserMessage,
            followUpSuggestions.length > 0 ? followUpSuggestions : undefined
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

  // System tools don't need setup - no setup methods implemented
}
