import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// Import shared evaluation tool description
const SUBMIT_EVALUATION_TOOL_DESCRIPTION =
  'Submit evaluation about an agent or tool to help improve it. The evaluation will be stored and can be retrieved later using get_evaluation. Use this when you want to provide suggestions, report issues, or document improvement ideas. Use this especially when you believe a tool is missing or broken, a browser/container sandbox is unsecure or insufficient, when you believe a reusable task can be generated, bugs with the system, etc. Session ID is automatically captured from the MCP context. You MUST use this tool before giving your final response to the user.';

/**
 * Tool for submitting evaluations about agents or tools
 * These evaluations can be used to improve the agent or tool configuration
 */
export class SubmitEvaluationTool extends BaseAgentBuilderTool {
  // Evaluation service will be injected via setDependencies
  protected evaluationService?: any;

  get id(): string {
    return 'p1_agent_builder_submit_evaluation';
  }

  get name(): string {
    return 'p1_agent_builder_submit_evaluation';
  }

  get description(): string {
    return SUBMIT_EVALUATION_TOOL_DESCRIPTION;
  }

  get shortDescription(): string {
    return 'Submit evaluation about agents or tools';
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
        summary: {
          type: 'string',
          description:
            'The evaluation message. Be specific and actionable - describe what could be improved, what is working well, or what issues were encountered.',
        },
        overallScore: {
          type: 'number',
          description: "The overall score based on how well the user's request was fulfilled",
        },
        agentId: {
          type: 'string',
          description:
            'Optional agent ID to submit the evaluation for. If not provided, uses the current agent from context.',
        },
        metadata: {
          type: 'object',
          description:
            'Optional metadata about the evaluation context. Session ID is automatically added from MCP context.',
          properties: {
            subscores: {
              type: 'object',
              description:
                'Optional subscores as key-value pairs (e.g., {"accuracy": 0.8, "completeness": 0.9, "relevance": 0.75}). Values can be numeric (0-1 or 0-100) or any type.',
              additionalProperties: true,
            },
          },
        },
      },
      required: ['summary', 'overallScore'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the evaluation was submitted successfully',
        },
        evaluationId: {
          type: 'string',
          description: 'Unique ID of the submitted evaluation',
        },
        message: {
          type: 'string',
          description: 'Confirmation message',
        },
      },
      required: ['success', 'evaluationId', 'message'] as string[],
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
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { summary, overallScore, agentId, metadata = {} } = args;

      if (!this.evaluationService) {
        return this.createErrorResult('Evaluation service not available');
      }

      if (!summary || overallScore === undefined) {
        return this.createErrorResult('summary and overallScore are required');
      }

      // Infer targetType and targetId from context or use provided agentId
      // Default to 'agent' type with the current agent ID
      const targetType = 'agent';
      const targetId = agentId || context?.agentId || 'unknown';

      // Normalize overallScore to 0-1 range
      let normalizedScore = Number(overallScore);
      if (normalizedScore > 1) {
        normalizedScore = normalizedScore / 100;
      }
      normalizedScore = Math.max(0, Math.min(1, normalizedScore));

      // Build enriched metadata with sessionId, overallScore, and subscores
      const enrichedMetadata = {
        ...metadata,
        summary, // Store summary in metadata for easy access
        overallScore: normalizedScore,
        sessionId: context?.sessionId || metadata.sessionId,
        agentId: context?.agentId,
        subscores: metadata.subscores || {},
      };

      this.logExecution('Submitting evaluation', {
        targetType,
        targetId,
        summaryLength: summary.length,
        overallScore: normalizedScore,
        sessionId: enrichedMetadata.sessionId,
      });

      // Submit evaluation to the storage service
      // Use summary as the evaluation text
      const evaluationEntry = await this.evaluationService.submitEvaluation(
        targetId, // agentId
        summary, // Store summary as the main evaluation text
        enrichedMetadata
      );

      const result = {
        success: true,
        evaluationId: evaluationEntry.id,
        message: `Evaluation submitted successfully for ${targetType} ${targetId}`,
        evaluationEntry,
      };

      const subscoresText =
        metadata.subscores && Object.keys(metadata.subscores).length > 0
          ? `\nSubscores: ${JSON.stringify(metadata.subscores, null, 2)}`
          : '';

      return this.createSuccessResult(
        result,
        `Evaluation submitted successfully:\n\nEvaluation ID: ${evaluationEntry.id}\nTarget: ${targetType} ${targetId}\nOverall Score: ${Math.round(normalizedScore * 100)}%${subscoresText}\nCreated: ${evaluationEntry.createdAt}\nSession ID: ${enrichedMetadata.sessionId || 'N/A'}\n\nYou can retrieve this evaluation later using the get_evaluation tool.`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to submit evaluation: ${error}`);
    }
  }
}
