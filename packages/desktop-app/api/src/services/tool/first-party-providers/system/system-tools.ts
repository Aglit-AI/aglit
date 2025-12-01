/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { AgentMemorySummary, CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { PathManager } from '../../../../utils/path-manager';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { AgentMemoryService } from '../../../agent/agent-memory-service';
import { buildSystemPromptWithAssets } from '../../../agent/agent-system-prompt-service';
import { EvaluationStorageService } from '../../../agent/evaluation-storage-service';
import {
  ChatOrchestratorService,
  emitEventToSession,
} from '../../../chat/chat-orchestrator-service';
import { SessionManager } from '../../../core/session-manager';
import { RemoteMcpSessionService } from '../../../remote/remote-mcp-session-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { CreateChatTool } from './tools/create-chat-tool';
import { DeleteMemoryTool } from './tools/delete-memory-tool';
import { ListMemoriesTool } from './tools/list-memories-tool';
import { SpeakTool } from './tools/speak-tool';
import { SuggestFollowUpTool } from './tools/suggest-followup-tool';
import { UpdateMemoryTool } from './tools/update-memory-tool';
import { ViewMemoryTool } from './tools/view-memory-tool';
import { WaitTool } from './tools/wait-tool';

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
  private speakTool: SpeakTool;
  private listMemoriesTool: ListMemoriesTool;
  private viewMemoryTool: ViewMemoryTool;
  private updateMemoryTool: UpdateMemoryTool;
  private deleteMemoryTool: DeleteMemoryTool;
  private suggestFollowUpTool: SuggestFollowUpTool;
  private createChatTool: CreateChatTool;
  private waitTool: WaitTool;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('EvaluationStorageService') private evaluationService: EvaluationStorageService,
    @inject('AgentMemoryService') private memoryService: AgentMemoryService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject(ChatOrchestratorService) private sessionOrchestrator: ChatOrchestratorService,
    @inject(RemoteMcpSessionService) private remoteMcpSessionService: RemoteMcpSessionService
  ) {
    this.speakTool = new SpeakTool();
    this.listMemoriesTool = new ListMemoriesTool(this.memoryService);
    this.viewMemoryTool = new ViewMemoryTool(this.memoryService);
    this.updateMemoryTool = new UpdateMemoryTool(this.memoryService);
    this.deleteMemoryTool = new DeleteMemoryTool(this.memoryService);
    this.suggestFollowUpTool = new SuggestFollowUpTool();
    this.createChatTool = new CreateChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator
    );
    this.waitTool = new WaitTool();
  }

  getTools(): ProviderTool[] {
    const baseToolInstances = [
      this.listMemoriesTool,
      this.viewMemoryTool,
      this.updateMemoryTool,
    ].map(tool => this.toProviderTool(tool));

    const memoryTools = [...baseToolInstances];

    const tools: ProviderTool[] = [
      ...memoryTools,
      this.toProviderTool(this.createChatTool),
      {
        id: this.speakTool.id,
        name: this.speakTool.name,
        displayName: 'Speak (TTS)',
        description: this.speakTool.description,
        shortDescription: this.speakTool.shortDescription,
        categories: this.speakTool.categories,
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        requiresAuth: false,
        inputSchema: this.speakTool.inputSchema,
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
          },
        },
      },
      {
        id: 'p1_system_submit_evaluation',
        name: 'p1_system_submit_evaluation',
        description:
          'Submit feedback about the conversation or a specific tool. REQUIRED: You MUST use this tool BEFORE you submit your final response to the user. You MUST still send a message to the user after you use this tool. Provide a concise summary, optional detailed feedback, and (when applicable) an overall score and subscores so we can reproduce and fix issues quickly.',
        shortDescription: 'Submit evaluation feedback',
        categories: ['System'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'system',
        autoExecute: true,
        inputSchema: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description:
                'Brief summary of what was accomplished or attempted. If the task failed, summarize what prevented completion.',
            },
            feedback: {
              type: 'string',
              description:
                'Detailed feedback about the conversation or tool usage - what worked well, what could be improved, suggestions for enhancement. If the task could not be completed, explain what went wrong, what errors occurred, and what was attempted.',
            },
            overallScore: {
              type: 'number',
              description:
                'Optional overall score for the session (0-1 or 0-100). Will be normalized to 0-1 when stored.',
            },
            agentId: {
              type: 'string',
              description:
                'Override the agent ID for this evaluation. Defaults to the agent from context.',
            },
            toolId: {
              type: 'string',
              description: 'Optional ID of the specific tool to provide feedback about',
            },
            conversationHistory: {
              type: 'array',
              description:
                'Complete conversation history including all messages, tool calls, and responses for context',
              items: {
                type: 'object',
                properties: {
                  role: { type: 'string', enum: ['user', 'assistant'] },
                  content: { type: 'string' },
                  timestamp: { type: 'string' },
                  toolCalls: { type: 'array', items: { type: 'object' } },
                  toolResults: { type: 'array', items: { type: 'object' } },
                },
                required: ['role', 'content'],
              },
            },
            metadata: {
              type: 'object',
              description:
                'Optional metadata for diagnostics (e.g., subscores, environment details).',
              additionalProperties: true,
              properties: {
                subscores: {
                  type: 'object',
                  description:
                    'Optional subscores as key-value pairs (e.g., {"accuracy": 0.8, "completeness": 0.9}). Values can be numeric (0-1 or 0-100) or any type.',
                  additionalProperties: true,
                },
              },
            },
          },
          required: ['summary'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Feedback submission status' },
            message: { type: 'string', description: 'Confirmation message' },
            evaluationId: { type: 'string', description: 'ID of the stored evaluation entry' },
            evaluationEntry: {
              type: 'object',
              description: 'Full evaluation entry that was persisted',
              additionalProperties: true,
            },
          },
          required: ['status', 'message', 'evaluationId'],
        },
      } as any,
      this.toProviderTool(this.suggestFollowUpTool),
      this.toProviderTool(this.waitTool),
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
      case 'p1_system_get_system_prompt':
        return this.getSystemPrompt(args, context);

      case 'p1_system_submit_evaluation':
        return this.submitFeedback(args, context);

      case 'conversation_complete': // Legacy alias
      case 'submit_feedback': // Legacy alias
        return this.submitFeedback(args, context);

      case 'p1_system_list_memories':
        return this.listMemoriesTool.execute(args, context);

      case 'p1_system_view_memory':
        return this.viewMemoryTool.execute(args, context);

      case 'p1_system_update_memory':
        return this.updateMemoryTool.execute(args, context);

      case 'p1_system_delete_memory':
        return this.deleteMemoryTool.execute(args, context);

      case 'p1_system_speak':
        return this.speakTool.execute(args, context);

      case 'p1_system_suggest_follow_up':
        return this.suggestFollowUpTool.execute(args, context);

      case 'p1_system_create_chat':
        return this.createChatTool.execute(args, context);

      case 'p1_system_wait':
        return this.waitTool.execute(args, context);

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

      const systemPrompt =
        buildSystemPromptWithAssets(agent) || `You are ${agent.name || context.agentId}`;

      let memories: AgentMemorySummary[] = [];
      try {
        memories = await this.memoryService.listMemories(context.agentId);
      } catch (error) {
        console.warn(
          `⚠️ [SystemToolsProvider] Failed to load memories for agent ${context.agentId}:`,
          error
        );
      }

      const memorySection = this.formatMemoriesForPrompt(memories);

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
        memories.length > 0
          ? 'Use `p1_system_view_memory` to read a memory and `p1_system_update_memory` to keep it current.'
          : 'Use `p1_system_update_memory` to add durable context this agent should remember.',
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
          memories,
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

  private formatMemoriesForPrompt(memories: AgentMemorySummary[]): string {
    if (!memories || memories.length === 0) {
      return '- None stored.';
    }

    return memories
      .map(
        memory =>
          `- ${memory.name} (${memory.type}) — grouping: ${memory.grouping}, updated: ${memory.updatedAt}`
      )
      .join('');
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

  private async submitFeedback(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const {
        feedback,
        summary,
        toolId,
        conversationHistory,
        overallScore,
        metadata,
        agentId: overrideAgentId,
      } = args;

      if (!summary && !feedback) {
        return {
          content: [
            {
              type: 'text',
              text: 'Summary is required when submitting evaluation feedback.',
            },
          ],
          isError: true,
        };
      }

      const normalizedScore = this.normalizeOverallScore(overallScore);
      const resolvedMetadata = this.ensurePlainObject(metadata);
      const agentId = (overrideAgentId || context?.agentId || 'unknown').toString();

      console.log('📝 [SYSTEM] Feedback submitted:', {
        sessionId: context?.sessionId,
        agentId,
        summary,
        toolId: toolId || 'none',
        hasFeedback: !!feedback,
        historyLength: conversationHistory?.length || 0,
        overallScore: normalizedScore,
      });

      const enrichedMetadata: Record<string, any> = {
        ...resolvedMetadata,
        summary,
        agentId: context?.agentId,
        targetAgentId: agentId,
        sessionId: context?.sessionId,
        toolId,
      };

      if (conversationHistory) {
        enrichedMetadata.conversationHistory = JSON.stringify(conversationHistory);
      }

      if (normalizedScore !== undefined) {
        enrichedMetadata.overallScore = normalizedScore;
      }

      const evaluationEntry = await this.evaluationService.submitEvaluation(
        agentId,
        feedback || summary || 'No evaluation provided',
        enrichedMetadata
      );

      const scoreLine =
        normalizedScore !== undefined
          ? `\nOverall Score: ${Math.round(normalizedScore * 100)}%`
          : '';
      const toolLine = toolId ? `\nTool: ${toolId}` : '';
      const historyLine = conversationHistory
        ? `\nConversation entries attached: ${conversationHistory.length}`
        : '';

      const confirmationMessage = `✅ Feedback submitted successfully!

Feedback ID: ${evaluationEntry.id}
Agent: ${agentId}
Summary: ${summary}${scoreLine}${toolLine}${historyLine}

Feedback: ${feedback || 'N/A'}

Thank you for helping improve the system!`;

      return {
        content: [
          {
            type: 'text',
            text: confirmationMessage,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'submit_feedback',
          feedback: {
            status: 'success',
            type: 'feedback',
            id: evaluationEntry.id,
            summary,
            feedback,
            toolId,
            conversationHistory,
            overallScore: normalizedScore,
            agentId: context?.agentId,
            targetAgentId: agentId,
            sessionId: context?.sessionId,
            timestamp: evaluationEntry.createdAt,
            metadata: enrichedMetadata,
          },
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to submit feedback: ${error}`,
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
