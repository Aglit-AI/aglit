import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for submitting evaluations about agents or tools
 * These evaluations can be used to improve the agent or tool configuration
 */
export class SubmitEvaluationTool extends BaseAgentBuilderTool {
  // Evaluation service will be injected via setDependencies
  protected evaluationService?: any;

  get id(): string {
    return 'submit_evaluation';
  }

  get name(): string {
    return 'Submit Evaluation';
  }

  get description(): string {
    return 'Submit evaluation about an agent or tool to help improve it. The evaluation will be stored and can be retrieved later using get_evaluation. Use this when you want to provide suggestions, report issues, or document improvement ideas. Session ID is automatically captured from the MCP context.';
  }

  get shortDescription(): string {
    return 'Submit evaluation about agents or tools';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'Evaluation'];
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
          description: 'Whether this evaluation is for an agent or a tool'
        },
        targetId: {
          type: 'string',
          description: 'The ID of the agent or tool this evaluation is about'
        },
        evaluation: {
          type: 'string',
          description: 'The evaluation message. Be specific and actionable - describe what could be improved, what is working well, or what issues were encountered.'
        },
        metadata: {
          type: 'object',
          description: 'Optional metadata about the evaluation context. Session ID is automatically added from MCP context.',
          properties: {
            version: {
              type: 'string',
              description: 'Version of the agent or tool this evaluation is about'
            },
            chatId: {
              type: 'string',
              description: 'Chat ID where the issue was encountered (if applicable)'
            },
            toolExecutionId: {
              type: 'string',
              description: 'Tool execution ID related to this evaluation (if applicable)'
            },
            summary: {
              type: 'string',
              description: 'Brief summary of the evaluation (used in UI display)'
            },
            subscores: {
              type: 'object',
              description: 'Optional subscores as key-value pairs (e.g., {"accuracy": 0.8, "completeness": 0.9, "relevance": 0.75}). Values can be numeric (0-1 or 0-100) or any type.',
              additionalProperties: true
            }
          }
        }
      },
      required: ['targetType', 'targetId', 'evaluation'] as string[]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the evaluation was submitted successfully'
        },
        evaluationId: {
          type: 'string',
          description: 'Unique ID of the submitted evaluation'
        },
        message: {
          type: 'string',
          description: 'Confirmation message'
        }
      },
      required: ['success', 'evaluationId', 'message'] as string[]
    };
  }

  /**
   * Set dependencies including the evaluation service
   */
  public setDependencies(
    toolsProviderService?: any,
    agentManagementService?: any,
    userToolsService?: any,
    evaluationService?: any
  ): void {
    super.setDependencies(toolsProviderService, agentManagementService, userToolsService, evaluationService);
    this.evaluationService = evaluationService;
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { targetType, targetId, evaluation, metadata = {} } = args;

      if (!this.evaluationService) {
        return this.createErrorResult('Evaluation service not available');
      }

      if (!targetType || !targetId || !evaluation) {
        return this.createErrorResult('targetType, targetId, and evaluation are required');
      }

      if (targetType !== 'agent' && targetType !== 'tool') {
        return this.createErrorResult('targetType must be either "agent" or "tool"');
      }

      // Automatically add sessionId from MCP context if available
      const enrichedMetadata = {
        ...metadata,
        sessionId: context?.sessionId || metadata.sessionId
      };

      this.logExecution('Submitting evaluation', {
        targetType,
        targetId,
        evaluationLength: evaluation.length,
        sessionId: enrichedMetadata.sessionId
      });

      // Submit evaluation to the storage service
      const evaluationEntry = await this.evaluationService.submitEvaluation(
        targetType,
        targetId,
        evaluation,
        enrichedMetadata
      );

      const result = {
        success: true,
        evaluationId: evaluationEntry.id,
        message: `Evaluation submitted successfully for ${targetType} ${targetId}`,
        evaluationEntry
      };

      return this.createSuccessResult(
        result,
        `Evaluation submitted successfully:\n\nEvaluation ID: ${evaluationEntry.id}\nTarget: ${targetType} ${targetId}\nCreated: ${evaluationEntry.createdAt}\nSession ID: ${enrichedMetadata.sessionId || 'N/A'}\n\nYou can retrieve this evaluation later using the get_evaluation tool.`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to submit evaluation: ${error}`);
    }
  }
}
