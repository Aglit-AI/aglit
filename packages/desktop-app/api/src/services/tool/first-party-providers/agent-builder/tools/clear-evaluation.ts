import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for marking evaluations as addressed
 * Use this after incorporating evaluation into an agent or tool update
 */
export class ClearEvaluationTool extends BaseAgentBuilderTool {
  // Evaluation service will be injected via setDependencies
  protected evaluationService?: any;

  get id(): string {
    return 'p1_agent_builder_clear_evaluation';
  }

  get name(): string {
    return 'p1_agent_builder_clear_evaluation';
  }

  get description(): string {
    return 'Mark evaluation entries as addressed. Use this after incorporating evaluation into an agent or tool update. The evaluation will be marked as addressed but not deleted, so you can still view it in the Evaluations tab for historical reference.';
  }

  get shortDescription(): string {
    return 'Mark evaluation as addressed';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        evaluationIds: {
          type: 'array',
          description: 'Array of evaluation IDs to mark as addressed',
          items: {
            type: 'string',
          },
        },
      },
      required: ['evaluationIds'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether evaluation was marked as addressed successfully',
        },
        updated: {
          type: 'number',
          description: 'Number of evaluation entries marked as addressed',
        },
        errors: {
          type: 'array',
          description: 'Any errors encountered while marking evaluation',
          items: {
            type: 'string',
          },
        },
        message: {
          type: 'string',
          description: 'Summary message',
        },
      },
      required: ['success', 'updated', 'errors', 'message'] as string[],
    };
  }

  /**
   * Set dependencies including the evaluation service
   */
  public setDependencies(
    toolsProviderService?: any,
    agentManagementService?: any,
    userToolsService?: any,
    evaluationService?: any,
    sessionsService?: any
  ): void {
    super.setDependencies(
      toolsProviderService,
      agentManagementService,
      userToolsService,
      evaluationService,
      sessionsService
    );
    this.evaluationService = evaluationService;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { evaluationIds } = args;

      if (!this.evaluationService) {
        return this.createErrorResult('Evaluation service not available');
      }

      if (!evaluationIds || !Array.isArray(evaluationIds) || evaluationIds.length === 0) {
        return this.createErrorResult('evaluationIds must be a non-empty array');
      }

      this.logExecution('Marking evaluation as addressed', {
        count: evaluationIds.length,
        ids: evaluationIds,
      });

      // Mark evaluation as addressed
      const { updated, errors } =
        await this.evaluationService.markEvaluationAsAddressed(evaluationIds);

      const result = {
        success: errors.length === 0,
        updated,
        errors,
        message:
          `Marked ${updated} evaluation entries as addressed` +
          (errors.length > 0 ? ` (${errors.length} errors)` : ''),
      };

      let outputMessage = `Evaluation Update Summary:\n\n`;
      outputMessage += `✅ Successfully marked ${updated} evaluation entries as addressed\n`;

      if (errors.length > 0) {
        outputMessage += `\n❌ Errors encountered:\n`;
        errors.forEach((error: string, idx: number) => {
          outputMessage += `   ${idx + 1}. ${error}\n`;
        });
      }

      outputMessage += `\nNote: Addressed evaluations are still available for viewing in the Evaluations tab with an "ADDRESSED" status.`;

      return this.createSuccessResult(result, outputMessage);
    } catch (error) {
      return this.createErrorResult(`Failed to clear evaluation: ${error}`);
    }
  }
}
