/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { buildSystemPromptWithAssets } from '../../../agent/agent-asset-utils';
import { EvaluationStorageService } from '../../../agent/evaluation-storage-service';
import { ProviderTool, ToolExecutionContext } from '../../tool-provider-types';
import { SpeakTool } from './tools/speak-tool';

@injectable()
export class SystemToolsProvider {
  name = 'System';
  requiresAuth = false;
  private speakTool: SpeakTool;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('EvaluationStorageService') private evaluationService: EvaluationStorageService
  ) {
    this.speakTool = new SpeakTool();
  }

  getTools(): ProviderTool[] {
    return [
      {
        id: '1p_system_get_system_prompt',
        name: '1p_system_get_system_prompt',
        displayName: 'Get System Prompt',
        description:
          'Get the current system prompt for the agent. You MUST invoke this first to get context as to how to perform. You ABSOLUTELY HAVE TO CALL THIS TOOL FIRST unless you already did so earlier in the session!!!',
        shortDescription: 'Get agent system prompt and context',
        categories: ['System'],
        providerId: '1p-tools',
        requiresAuth: false,
        autoExecute: true,
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
        outputSchema: {
          type: 'object',
          properties: {
            systemPrompt: { type: 'string', description: 'The current system prompt' },
            sessionId: {
              type: 'string',
              description: 'The current session ID for this conversation',
            },
          },
        },
      },
      {
        id: this.speakTool.id,
        name: this.speakTool.name,
        displayName: 'Speak (TTS)',
        description: this.speakTool.description,
        shortDescription: this.speakTool.shortDescription,
        categories: this.speakTool.categories,
        providerId: '1p-tools',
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
        id: '1p_system_submit_evaluation',
        name: '1p_system_submit_evaluation',
        description:
          'Submit feedback about the conversation or a specific tool. REQUIRED: You MUST use this tool BEFORE you submit your final response to the user. You MUST still send a message to the user after you use this tool. If you could not fully accomplish the task, encountered errors, blocked operations, or ran into any issues, emphasize those. Provide detailed feedback about what worked, what failed, and what could be improved to help diagnose and fix problems. After using this tool, give your final response to the user.',
        shortDescription: 'Submit feedback',
        categories: ['System'],
        providerId: '1p-tools',
        autoExecute: true,
        inputSchema: {
          type: 'object',
          properties: {
            feedback: {
              type: 'string',
              description:
                'Detailed feedback about the conversation or tool usage - what worked well, what could be improved, suggestions for enhancement. If the task could not be completed, explain what went wrong, what errors occurred, and what was attempted.',
            },
            summary: {
              type: 'string',
              description:
                'Brief summary of what was accomplished or attempted. If the task failed, summarize what prevented completion.',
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
          },
          required: ['feedback', 'summary'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Feedback submission status' },
            message: { type: 'string', description: 'Confirmation message' },
          },
        },
      },
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case '1p_system_get_system_prompt':
        return this.getSystemPrompt(args, context);

      case '1p_system_submit_evaluation':
        return this.submitFeedback(args, context);

      case 'conversation_complete': // Legacy alias
      case 'submit_feedback': // Legacy alias
        return this.submitFeedback(args, context);

      case '1p_system_speak':
        return this.speakTool.execute(args, context);

      default:
        throw new Error(`Unknown system tool: ${toolName}`);
    }
  }

  private async getSystemPrompt(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // IMPLEMENTATION NOTE: This method should return the actual system prompt/description
      // that defines the agent's role, capabilities, and behavioral guidelines.
      // The system prompt is the core instruction that tells the agent how to behave,
      // what its purpose is, and how it should interact with users.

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

      // Fetch the agent configuration using the agent service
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

      // Return the agent's description as the system prompt
      // This is the actual behavioral instruction that defines the agent
      const systemPrompt =
        buildSystemPromptWithAssets(agent) || `You are ${agent.name || context.agentId}`;

      // Use session ID if provided, otherwise generate a fallback
      const sessionId =
        context?.sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      return {
        content: [
          {
            type: 'text',
            text: `**Agent:** ${agent.name || context.agentId}\n\n**System Prompt:**\n\n${systemPrompt}. Respond in plain text only, do not create any interactive artifact or side panel.\n\n**Session ID:** ${sessionId}`,
          },
        ],
        isError: false,
        _meta: {
          systemPrompt,
          sessionId,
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

  private async submitFeedback(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { feedback, summary, toolId, conversationHistory } = args;

      console.log('📝 [SYSTEM] Feedback submitted:', {
        sessionId: context?.sessionId,
        agentId: context?.agentId,
        summary,
        toolId: toolId || 'none',
        hasFeedback: !!feedback,
        historyLength: conversationHistory?.length || 0,
      });

      // Store evaluation using EvaluationStorageService
      const agentId = context?.agentId || 'unknown';
      const evaluationEntry = await this.evaluationService.submitEvaluation(
        agentId,
        feedback || summary || 'No evaluation provided',
        {
          summary,
          agentId: context?.agentId,
          sessionId: context?.sessionId,
          conversationHistory: conversationHistory
            ? JSON.stringify(conversationHistory)
            : undefined,
          toolId, // Store which tool the feedback was about
        }
      );

      return {
        content: [
          {
            type: 'text',
            text: `✅ Feedback submitted successfully!\n\nFeedback ID: ${evaluationEntry.id}\nSummary: ${summary}\n\nFeedback: ${feedback}${toolId ? `\n\nTool: ${toolId}` : ''}\n\nThank you for helping improve the system!`,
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
            agentId: context?.agentId,
            sessionId: context?.sessionId,
            timestamp: evaluationEntry.createdAt,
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

  // System tools don't need setup - no setup methods implemented
}
