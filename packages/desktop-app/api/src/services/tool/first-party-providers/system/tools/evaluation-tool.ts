import type { CallToolResult, P1SystemEvaluationInput } from '@aglit-ai/types';

import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Unified tool for evaluation management
 * Actions: get, clear
 */
export class EvaluationTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_evaluation';
  }

  get name(): string {
    return 'p1_system_evaluation';
  }

  get displayName(): string {
    return 'Evaluation';
  }

  get description(): string {
    return 'Manage evaluation entries. Get or clear evaluation feedback for agents or tools.';
  }

  get shortDescription(): string {
    return 'Manage evaluation entries';
  }

  get categories(): string[] {
    return ['Builder', 'System'];
  }

  get autoExecute(): string[] {
    return ['get'];
  }

  async execute(
    args: P1SystemEvaluationInput,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (args.action) {
      case 'get':
        return this.getEvaluation(args);
      case 'clear':
        return this.clearEvaluation(args);
      default:
        return this.createErrorResult(`Unknown action: ${(args as any).action}`);
    }
  }

  private async getEvaluation(args: P1SystemEvaluationInput): Promise<CallToolResult> {
    const evaluationService = this.evaluationService;

    if (!evaluationService) {
      return this.createErrorResult('Evaluation service not available');
    }

    const { targetType, targetId, includeAddressed = true, limit } = args;

    if (!targetType || !targetId) {
      return this.createErrorResult('targetType and targetId are required for get action');
    }

    try {
      let entries;
      if (targetType === 'agent') {
        entries = await evaluationService.getAgentEvaluation(targetId, {
          includeAddressed,
          limit,
        });
      } else if (targetType === 'tool') {
        entries = await evaluationService.getToolEvaluation(targetId, {
          includeAddressed,
          limit,
        });
      } else {
        return this.createErrorResult(`Invalid targetType: ${targetType}`);
      }

      return this.createSuccessResult(
        {
          targetType,
          targetId,
          entries: entries || [],
          count: entries?.length || 0,
        },
        'system',
        `Retrieved ${entries?.length || 0} evaluation entries for ${targetType} ${targetId}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to get evaluation: ${message}`);
    }
  }

  private async clearEvaluation(args: P1SystemEvaluationInput): Promise<CallToolResult> {
    const evaluationService = this.evaluationService;

    if (!evaluationService) {
      return this.createErrorResult('Evaluation service not available');
    }

    const { evaluationIds } = args;

    if (!evaluationIds || evaluationIds.length === 0) {
      return this.createErrorResult('evaluationIds is required for clear action');
    }

    try {
      const clearedCount = await evaluationService.markAsAddressed(evaluationIds);

      return this.createSuccessResult(
        {
          clearedCount,
          evaluationIds,
        },
        'system',
        `Cleared ${clearedCount} evaluation entries`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to clear evaluation: ${message}`);
    }
  }
}
