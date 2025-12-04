import { AgentToolEvaluation, CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for retrieving evaluation about agents or tools
 * Use this to get improvement suggestions and user evaluation
 */
export class GetEvaluationTool extends BaseAgentBuilderTool {
  // Evaluation service will be injected via setDependencies
  protected evaluationService?: any;

  get id(): string {
    return 'p1_system_get_evaluation';
  }

  get name(): string {
    return 'p1_system_get_evaluation';
  }

  get description(): string {
    return 'Retrieve evaluation for an agent or tool. Returns all evaluation entries including suggestions, issues, and improvement ideas. You can filter to show only unaddressed evaluation. Use this before updating an agent or tool to incorporate user evaluation.';
  }

  get shortDescription(): string {
    return 'Retrieve evaluation for agents or tools';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        targetType: {
          type: 'string',
          enum: ['agent', 'tool'],
          description: 'Whether to get evaluation for an agent or a tool',
        },
        targetId: {
          type: 'string',
          description: 'The ID of the agent or tool to get evaluation for',
        },
        includeAddressed: {
          type: 'boolean',
          description:
            'Whether to include evaluation that has already been addressed. Default is true (show all evaluation)',
          default: true,
        },
        limit: {
          type: 'number',
          description:
            'Maximum number of evaluation entries to return. If not specified, returns all evaluation.',
        },
      },
      required: ['targetType', 'targetId'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether evaluation was retrieved successfully',
        },
        evaluation: {
          type: 'array',
          description: 'Array of evaluation entries',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              targetType: { type: 'string' },
              targetId: { type: 'string' },
              evaluation: { type: 'string' },
              createdAt: { type: 'string' },
              addressed: { type: 'boolean' },
              addressedAt: { type: 'string' },
              metadata: { type: 'object' },
            },
          },
        },
        summary: {
          type: 'object',
          description: 'Summary of evaluation counts',
          properties: {
            total: { type: 'number' },
            unaddressed: { type: 'number' },
            addressed: { type: 'number' },
          },
        },
        examplePhrase: {
          type: 'string',
          description:
            'Example phrase from the most recent unaddressed evaluation (for UI display)',
        },
      },
      required: ['success', 'evaluation', 'summary'] as string[],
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
      const { targetType, targetId, includeAddressed = true, limit } = args;

      if (!this.evaluationService) {
        return this.createErrorResult('Evaluation service not available');
      }

      if (!targetType || !targetId) {
        return this.createErrorResult('targetType and targetId are required');
      }

      if (targetType !== 'agent' && targetType !== 'tool') {
        return this.createErrorResult('targetType must be either "agent" or "tool"');
      }

      this.logExecution('Retrieving evaluation', {
        targetType,
        targetId,
        includeAddressed,
        limit,
      });

      // Get evaluation from storage service
      let evaluation = await this.evaluationService.getEvaluations(
        targetType,
        targetId,
        includeAddressed
      );

      // Apply limit if specified
      if (limit && typeof limit === 'number' && limit > 0) {
        evaluation = evaluation.slice(0, limit);
      }

      // Get summary
      const summary = await this.evaluationService.getEvaluationSummary(targetType, targetId);

      // Get latest unaddressed evaluation for example phrase
      const latestUnaddressed = await this.evaluationService.getLatestUnaddressedEvaluation(
        targetType,
        targetId,
        1
      );
      const examplePhrase =
        latestUnaddressed.length > 0
          ? this.truncateForExample(latestUnaddressed[0].evaluation)
          : undefined;

      const result = {
        success: true,
        evaluation,
        summary,
        examplePhrase,
        message: `Retrieved ${evaluation.length} evaluation entries for ${targetType} ${targetId} (${summary.unaddressed} unaddressed)`,
      };

      // Format the output message
      let outputMessage = `Retrieved ${evaluation.length} evaluation entries for ${targetType} ${targetId}\n\n`;
      outputMessage += `Summary:\n`;
      outputMessage += `- Total: ${summary.total}\n`;
      outputMessage += `- Unaddressed: ${summary.unaddressed}\n`;
      outputMessage += `- Addressed: ${summary.addressed}\n\n`;

      if (evaluation.length > 0) {
        outputMessage += `Evaluation entries:\n\n`;
        evaluation.forEach((f: AgentToolEvaluation, idx: number) => {
          outputMessage += `${idx + 1}. [${f.addressed ? 'ADDRESSED' : 'UNADDRESSED'}] (${f.createdAt})\n`;
          outputMessage += `   ID: ${f.id}\n`;
          outputMessage += `   ${f.evaluation}\n\n`;
        });
      } else {
        outputMessage += `No evaluation found for this ${targetType}.\n`;
      }

      return this.createSuccessResult(result, outputMessage);
    } catch (error) {
      return this.createErrorResult(`Failed to retrieve evaluation: ${error}`);
    }
  }

  /**
   * Truncate evaluation text for example phrase display
   */
  private truncateForExample(text: string, maxLength: number = 60): string {
    if (text.length <= maxLength) {
      return text;
    }
    return text.substring(0, maxLength - 3) + '...';
  }
}
