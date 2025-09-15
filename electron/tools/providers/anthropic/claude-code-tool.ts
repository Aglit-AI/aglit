/**
 * Claude Code Tool Provider
 * Provides access to Claude Code CLI functionality through the execute_command tool
 */

import { injectable, inject } from 'tsyringe';
import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { AgentManagementService } from '../../../routers/services/agent-management-service.js';

@injectable()
export class ClaudeCodeToolProvider implements ToolProvider {
  name = 'Anthropic';
  requiresAuth = false;

  constructor(
    @inject('ToolRegistry') private toolRegistry: ToolRegistry,
    @inject('AgentManagementService') private agentManagementService: AgentManagementService
  ) { }

  getTools(): Tool[] {
    return [
      {
        id: 'claude_code',
        name: 'Claude Code',
        description: 'Execute complex coding tasks using Claude CLI through secure terminal execution. This tool can perform file operations, git commands, code generation, refactoring, and multi-step development workflows. Supports MCP server integration with --scope local flag.',
        category: 'anthropic',
        providerId: 'Anthropic',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: 'The prompt/instruction for Claude Code to execute. Be specific about what you want to accomplish.'
            },
            workingDirectory: {
              type: 'string',
              description: 'The directory to run Claude Code in. Defaults to current working directory.',
              default: process.cwd()
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of specific tools to make available to Claude Code',
              default: []
            }
          },
          required: ['prompt']
        },
        outputSchema: {
          type: 'object',
          properties: {
            output: { type: 'string', description: 'The output from Claude Code execution' },
            success: { type: 'boolean', description: 'Whether the execution was successful' },
            workingDirectory: { type: 'string', description: 'The directory where the command was executed' }
          }
        },
        security: {
          type: 'object',
          properties: {
            cliFlags: {
              type: 'array',
              items: { type: 'string' },
              description: 'CLI flags to apply (e.g., ["--scope", "local", "--verbose"])',
              default: []
            },
            timeout: {
              type: 'number',
              description: 'Execution timeout in seconds (leave blank for no timeout)',
              default: 0
            },
            workingDirectoryRestrictions: {
              type: 'array',
              items: { type: 'string' },
              description: 'Allowed working directories for Claude Code execution',
              default: []
            }
          }
        }
      }
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'claude_code':
        return this.executeClaudeCode(args, context);

      default:
        throw new Error(`Unknown Anthropic tool: ${toolName}`);
    }
  }

  private async executeClaudeCode(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { prompt, workingDirectory = process.cwd(), tools = [] } = args;

      if (!prompt) {
        return {
          content: [{
            type: 'text',
            text: 'Error: prompt is required for claude_code tool'
          }],
          isError: true
        };
      }

      if (!this.toolRegistry) {
        return {
          content: [{
            type: 'text',
            text: 'Error: ToolRegistry not available for claude_code tool'
          }],
          isError: true
        };
      }

      // Get tool flags from context
      const flags = context?.toolFlags || {};
      const {
        cliFlags = [],
        timeout = 0,
        allowFileOperations = true,
        allowGitOperations = true,
        workingDirectoryRestrictions = []
      } = flags;

      // Check working directory restrictions
      if (workingDirectoryRestrictions.length > 0) {
        const isAllowed = workingDirectoryRestrictions.some((allowed: string) =>
          workingDirectory.startsWith(allowed)
        );
        if (!isAllowed) {
          return {
            content: [{
              type: 'text',
              text: `❌ **Directory Not Allowed**\n\nClaude Code cannot execute in "${workingDirectory}".\n\nAllowed directories: ${workingDirectoryRestrictions.join(', ')}`
            }],
            isError: true
          };
        }
      }

      // Build Claude CLI command with stdin pipe to avoid hanging
      const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';
      let command = `echo "" | ${claudeCliName}`;

      // Add CLI flags from tool configuration
      if (cliFlags.length > 0) {
        command += ` ${cliFlags.join(' ')}`;
      }

      // Add print flag for non-interactive mode
      command += ` --print`;

      // Add tools specification if provided
      if (tools.length > 0) {
        command += ` --tools ${tools.join(',')}`;
      }

      // Add the prompt (escape quotes)
      const escapedPrompt = prompt.replace(/"/g, '\\"');
      command += ` "${escapedPrompt}"`;

      console.log(`🤖 [CLAUDE-CODE] Executing Claude CLI in ${workingDirectory}: "${prompt.substring(0, 100)}${prompt.length > 100 ? '...' : ''}"`);

      // Execute Claude CLI using the execute_command tool with streaming enabled
      const executeResult = await this.toolRegistry.executeTool(
        'execute_command',
        {
          command,
          workingDirectory,
          timeout: timeout > 0 ? timeout * 1000 : 0, // Convert seconds to milliseconds
          streaming: true // Enable streaming for real-time debugging
        },
        context?.userId || 'system',
        context?.chatId,
        undefined, // chat object
        context?.streamUpdate,
        context?.agentId
      );

      // Check if execution was successful
      const success = executeResult && !executeResult.isError;
      const output = this.extractOutputFromExecuteResult(executeResult);

      return {
        content: [{
          type: 'text',
          text: `**Claude Code Execution Results:**

**Working Directory:** ${workingDirectory}

**Command:** \`${command}\`

**Prompt:** ${prompt}

**Output:**
\`\`\`
${output}
\`\`\`

**Status:** ${success ? '✅ Success' : '❌ Failed'}`
        }],
        isError: !success,
        _meta: {
          toolName: 'claude_code',
          workingDirectory,
          success,
          command,
          outputLength: output.length,
          flags
        }
      };

    } catch (error) {
      console.error('❌ [CLAUDE-CODE] Execution error:', error);

      return {
        content: [{
          type: 'text',
          text: `Failed to execute Claude Code: ${error instanceof Error ? error.message : String(error)}`
        }],
        isError: true
      };
    }
  }


  /**
   * Extract output from execute_command tool result
   */
  private extractOutputFromExecuteResult(executeResult: any): string {
    if (!executeResult) {
      return 'No output generated';
    }

    // If executeResult has content array (CallToolResult format)
    if (executeResult.content && Array.isArray(executeResult.content) && executeResult.content.length > 0) {
      const textContent = executeResult.content.find((c: any) => c.type === 'text');
      if (textContent) {
        // Extract the actual command output from the formatted terminal result
        const text = textContent.text;

        // Look for output section in the terminal tool response
        const outputMatch = text.match(/\*\*Output:\*\*\s*```\s*([\s\S]*?)\s*```/);
        if (outputMatch) {
          return outputMatch[1].trim();
        }

        // Fallback to the full text if no output section found
        return text;
      }
    }

    // If executeResult is a direct string
    if (typeof executeResult === 'string') {
      return executeResult;
    }

    return 'No output generated';
  }
}