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
    return 'Retrieve evaluation entries (suggestions, issues) for an agent or tool. Filter by targetType (agent/tool) and targetId.';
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
