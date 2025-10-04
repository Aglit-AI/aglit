import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../../services/tool/tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for submitting feedback about agents or tools
 * This feedback can be used to improve the agent or tool configuration
 */
export class SubmitFeedbackTool extends BaseAgentBuilderTool {
  // Feedback service will be injected via setDependencies
  protected feedbackService?: any;

  get id(): string {
    return 'submit_feedback';
  }

  get name(): string {
    return 'Submit Feedback';
  }

  get description(): string {
    return 'Submit feedback about an agent or tool to help improve it. The feedback will be stored and can be retrieved later using get_feedback. Use this when you want to provide suggestions, report issues, or document improvement ideas.';
  }

  get shortDescription(): string {
    return 'Submit feedback about agents or tools';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'Feedback'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        targetType: {
          type: 'string',
          enum: ['agent', 'tool'],
          description: 'Whether this feedback is for an agent or a tool'
        },
        targetId: {
          type: 'string',
          description: 'The ID of the agent or tool this feedback is about'
        },
        feedback: {
          type: 'string',
          description: 'The feedback message. Be specific and actionable - describe what could be improved, what is working well, or what issues were encountered.'
        },
        metadata: {
          type: 'object',
          description: 'Optional metadata about the feedback context',
          properties: {
            version: {
              type: 'string',
              description: 'Version of the agent or tool this feedback is about'
            },
            chatId: {
              type: 'string',
              description: 'Chat ID where the issue was encountered (if applicable)'
            },
            toolExecutionId: {
              type: 'string',
              description: 'Tool execution ID related to this feedback (if applicable)'
            }
          }
        }
      },
      required: ['targetType', 'targetId', 'feedback'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the feedback was submitted successfully'
        },
        feedbackId: {
          type: 'string',
          description: 'Unique ID of the submitted feedback'
        },
        message: {
          type: 'string',
          description: 'Confirmation message'
        }
      },
      required: ['success', 'feedbackId', 'message'] as string[]
    };
  }

  /**
   * Set dependencies including the feedback service
   */
  public setDependencies(
    toolsProviderService?: any,
    agentManagementService?: any,
    userToolsService?: any,
    feedbackService?: any
  ): void {
    super.setDependencies(toolsProviderService, agentManagementService, userToolsService, feedbackService);
    this.feedbackService = feedbackService;
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { targetType, targetId, feedback, metadata } = args;

      if (!this.feedbackService) {
        return this.createErrorResult('Feedback service not available');
      }

      if (!targetType || !targetId || !feedback) {
        return this.createErrorResult('targetType, targetId, and feedback are required');
      }

      if (targetType !== 'agent' && targetType !== 'tool') {
        return this.createErrorResult('targetType must be either "agent" or "tool"');
      }

      this.logExecution('Submitting feedback', {
        targetType,
        targetId,
        feedbackLength: feedback.length
      });

      // Submit feedback to the storage service
      const feedbackEntry = await this.feedbackService.submitFeedback(
        targetType,
        targetId,
        feedback,
        metadata
      );

      const result = {
        success: true,
        feedbackId: feedbackEntry.id,
        message: `Feedback submitted successfully for ${targetType} ${targetId}`,
        feedbackEntry
      };

      return this.createSuccessResult(
        result,
        `Feedback submitted successfully:\n\nFeedback ID: ${feedbackEntry.id}\nTarget: ${targetType} ${targetId}\nCreated: ${feedbackEntry.createdAt}\n\nYou can retrieve this feedback later using the get_feedback tool.`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to submit feedback: ${error}`);
    }
  }
}
