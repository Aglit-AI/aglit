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
    return 'p1_system_clear_evaluation';
  }

  get name(): string {
    return 'p1_system_clear_evaluation';
  }

  get description(): string {
    return 'Mark evaluation entries as addressed after incorporating into agent/tool updates.';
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
