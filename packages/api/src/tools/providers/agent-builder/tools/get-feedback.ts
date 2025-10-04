import { AgentToolFeedback, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../../services/tool/tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for retrieving feedback about agents or tools
 * Use this to get improvement suggestions and user feedback
 */
export class GetFeedbackTool extends BaseAgentBuilderTool {
  // Feedback service will be injected via setDependencies
  protected feedbackService?: any;

  get id(): string {
    return 'get_feedback';
  }

  get name(): string {
    return 'Get Feedback';
  }

  get description(): string {
    return 'Retrieve feedback for an agent or tool. Returns all feedback entries including suggestions, issues, and improvement ideas. You can filter to show only unaddressed feedback. Use this before updating an agent or tool to incorporate user feedback.';
  }

  get shortDescription(): string {
    return 'Retrieve feedback for agents or tools';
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
          description: 'Whether to get feedback for an agent or a tool'
        },
        targetId: {
          type: 'string',
          description: 'The ID of the agent or tool to get feedback for'
        },
        includeAddressed: {
          type: 'boolean',
          description: 'Whether to include feedback that has already been addressed. Default is true (show all feedback)',
          default: true
        },
        limit: {
          type: 'number',
          description: 'Maximum number of feedback entries to return. If not specified, returns all feedback.',
        }
      },
      required: ['targetType', 'targetId'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether feedback was retrieved successfully'
        },
        feedback: {
          type: 'array',
          description: 'Array of feedback entries',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              targetType: { type: 'string' },
              targetId: { type: 'string' },
              feedback: { type: 'string' },
              createdAt: { type: 'string' },
              addressed: { type: 'boolean' },
              addressedAt: { type: 'string' },
              metadata: { type: 'object' }
            }
          }
        },
        summary: {
          type: 'object',
          description: 'Summary of feedback counts',
          properties: {
            total: { type: 'number' },
            unaddressed: { type: 'number' },
            addressed: { type: 'number' }
          }
        },
        examplePhrase: {
          type: 'string',
          description: 'Example phrase from the most recent unaddressed feedback (for UI display)'
        }
      },
      required: ['success', 'feedback', 'summary'] as string[]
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
      const { targetType, targetId, includeAddressed = true, limit } = args;

      if (!this.feedbackService) {
        return this.createErrorResult('Feedback service not available');
      }

      if (!targetType || !targetId) {
        return this.createErrorResult('targetType and targetId are required');
      }

      if (targetType !== 'agent' && targetType !== 'tool') {
        return this.createErrorResult('targetType must be either "agent" or "tool"');
      }

      this.logExecution('Retrieving feedback', {
        targetType,
        targetId,
        includeAddressed,
        limit
      });

      // Get feedback from storage service
      let feedback = await this.feedbackService.getFeedback(targetType, targetId, includeAddressed);

      // Apply limit if specified
      if (limit && typeof limit === 'number' && limit > 0) {
        feedback = feedback.slice(0, limit);
      }

      // Get summary
      const summary = await this.feedbackService.getFeedbackSummary(targetType, targetId);

      // Get latest unaddressed feedback for example phrase
      const latestUnaddressed = await this.feedbackService.getLatestUnaddressedFeedback(targetType, targetId, 1);
      const examplePhrase = latestUnaddressed.length > 0
        ? this.truncateForExample(latestUnaddressed[0].feedback)
        : undefined;

      const result = {
        success: true,
        feedback,
        summary,
        examplePhrase,
        message: `Retrieved ${feedback.length} feedback entries for ${targetType} ${targetId} (${summary.unaddressed} unaddressed)`
      };

      // Format the output message
      let outputMessage = `Retrieved ${feedback.length} feedback entries for ${targetType} ${targetId}\n\n`;
      outputMessage += `Summary:\n`;
      outputMessage += `- Total: ${summary.total}\n`;
      outputMessage += `- Unaddressed: ${summary.unaddressed}\n`;
      outputMessage += `- Addressed: ${summary.addressed}\n\n`;

      if (feedback.length > 0) {
        outputMessage += `Feedback entries:\n\n`;
        feedback.forEach((f: AgentToolFeedback, idx: number) => {
          outputMessage += `${idx + 1}. [${f.addressed ? 'ADDRESSED' : 'UNADDRESSED'}] (${f.createdAt})\n`;
          outputMessage += `   ID: ${f.id}\n`;
          outputMessage += `   ${f.feedback}\n\n`;
        });
      } else {
        outputMessage += `No feedback found for this ${targetType}.\n`;
      }

      return this.createSuccessResult(result, outputMessage);
    } catch (error) {
      return this.createErrorResult(`Failed to retrieve feedback: ${error}`);
    }
  }

  /**
   * Truncate feedback text for example phrase display
   */
  private truncateForExample(text: string, maxLength: number = 60): string {
    if (text.length <= maxLength) {
      return text;
    }
    return text.substring(0, maxLength - 3) + '...';
  }
}
