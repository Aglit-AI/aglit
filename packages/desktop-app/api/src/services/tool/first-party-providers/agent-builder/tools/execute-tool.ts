import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Tool for testing any available tool for validation purposes
 * Use this to actively test integrations before recommending them
 */
export class ExecuteToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_execute_tool';
  }

  get name(): string {
    return '1p_agent_builder_execute_tool';
  }

  get description(): string {
    return 'Test any available tool for validation purposes. Use this to actively test integrations before recommending them.';
  }

  get shortDescription(): string {
    return 'Test and validate available tools';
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
        toolName: {
          type: 'string',
          description: 'Name of the tool to execute',
        },
        parameters: {
          type: 'object',
          description: 'Parameters to pass to the tool',
        },
        testContext: {
          type: 'object',
          description: 'Optional test context and metadata',
          properties: {
            description: {
              type: 'string',
              description: 'Description of what this test is validating',
            },
            expectedOutcome: { type: 'string', description: 'Expected outcome of the test' },
          },
        },
      },
      required: ['toolName', 'parameters'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether the tool executed successfully' },
        result: { type: 'object', description: 'The tool execution result' },
        executionTime: { type: 'number', description: 'Execution time in milliseconds' },
        analysis: { type: 'string', description: 'Analysis of the execution result' },
        errors: { type: 'array', description: 'Any errors that occurred' },
      },
      required: ['success', 'result', 'executionTime', 'analysis', 'errors'] as string[],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolName, parameters = {}, testContext } = args;

      this.ensureToolsProviderService();

      const tool = await this.findTool(toolName);
      if (!tool) {
        return this.createErrorResult(`Tool not found: ${toolName}`);
      }

      this.logExecution('Executing tool for testing', {
        toolName,
        testDescription: testContext?.description,
        expectedOutcome: testContext?.expectedOutcome,
      });

      const startTime = Date.now();
      let executionResult;
      let success = false;
      const errors: string[] = [];

      try {
        // Execute the tool with provided parameters
        executionResult = await this.toolsProviderService!.executeTool(
          tool.name, // Use tool.name which is the full tool ID
          parameters,
          {
            ...context,
            sessionId: context?.sessionId || 'test-execution',
            agentId: 'agent-builder',
          }
        );
        success = !executionResult?.isError;
      } catch (toolError: any) {
        errors.push(toolError.message || 'Tool execution failed');
        executionResult = {
          content: [{ type: 'text', text: `Tool execution error: ${toolError.message}` }],
          isError: true,
        };
      }

      const executionTime = Date.now() - startTime;

      // Analyze the execution result
      let analysis = '';
      if (success) {
        const contentSize = JSON.stringify(executionResult).length;
        analysis = `✅ Tool executed successfully in ${executionTime}ms. Result size: ${Math.round(contentSize / 1024)}KB.`;

        if (testContext?.expectedOutcome) {
          analysis += ` Expected: ${testContext.expectedOutcome}`;
        }
      } else {
        analysis = `❌ Tool execution failed after ${executionTime}ms. Errors: ${errors.join(', ')}`;
      }

      const result = {
        success,
        result: executionResult,
        executionTime,
        analysis,
        errors,
        testContext: testContext || null,
        toolInfo: {
          name: tool.name,
          categories: tool.categories || [],
        },
      };

      this.logExecution('Tool execution test completed', {
        success,
        executionTime,
        errors: errors.length,
      });

      return this.createSuccessResult(
        result,
        `Tool execution test results:\n\n${JSON.stringify(result, null, 2)}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to execute tool test: ${error}`);
    }
  }
}
