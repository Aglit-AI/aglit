import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../../services/tool/tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for marking feedback as addressed
 * Use this after incorporating feedback into an agent or tool update
 */
export class ClearFeedbackTool extends BaseAgentBuilderTool {
  // Feedback service will be injected via setDependencies
  protected feedbackService?: any;

  get id(): string {
    return 'clear_feedback';
  }

  get name(): string {
    return 'Clear Feedback';
  }

  get description(): string {
    return 'Mark feedback entries as addressed. Use this after incorporating feedback into an agent or tool update. The feedback will be marked as addressed but not deleted, so you can still view it in the Feedback tab for historical reference.';
  }

  get shortDescription(): string {
    return 'Mark feedback as addressed';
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
        feedbackIds: {
          type: 'array',
          description: 'Array of feedback IDs to mark as addressed',
          items: {
            type: 'string'
          }
        }
      },
      required: ['feedbackIds'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether feedback was marked as addressed successfully'
        },
        updated: {
          type: 'number',
          description: 'Number of feedback entries marked as addressed'
        },
        errors: {
          type: 'array',
          description: 'Any errors encountered while marking feedback',
          items: {
            type: 'string'
          }
        },
        message: {
          type: 'string',
          description: 'Summary message'
        }
      },
      required: ['success', 'updated', 'errors', 'message'] as string[]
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
      const { feedbackIds } = args;

      if (!this.feedbackService) {
        return this.createErrorResult('Feedback service not available');
      }

      if (!feedbackIds || !Array.isArray(feedbackIds) || feedbackIds.length === 0) {
        return this.createErrorResult('feedbackIds must be a non-empty array');
      }

      this.logExecution('Marking feedback as addressed', {
        count: feedbackIds.length,
        ids: feedbackIds
      });

      // Mark feedback as addressed
      const { updated, errors } = await this.feedbackService.markFeedbackAsAddressed(feedbackIds);

      const result = {
        success: errors.length === 0,
        updated,
        errors,
        message: `Marked ${updated} feedback entries as addressed` + (errors.length > 0 ? ` (${errors.length} errors)` : '')
      };

      let outputMessage = `Feedback Update Summary:\n\n`;
      outputMessage += `✅ Successfully marked ${updated} feedback entries as addressed\n`;

      if (errors.length > 0) {
        outputMessage += `\n❌ Errors encountered:\n`;
        errors.forEach((error: string, idx: number) => {
          outputMessage += `   ${idx + 1}. ${error}\n`;
        });
      }

      outputMessage += `\nNote: Addressed feedback is still available for viewing in the Feedback tab with an "ADDRESSED" status.`;

      return this.createSuccessResult(result, outputMessage);
    } catch (error) {
      return this.createErrorResult(`Failed to clear feedback: ${error}`);
    }
  }
}
