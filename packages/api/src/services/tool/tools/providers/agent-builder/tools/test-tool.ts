import { CallToolResult } from '@aglit-ai/types';
import { exec } from 'child_process';
import { promisify } from 'util';
import { resolveEntryPoint, resolveToolDirectory } from '../../../../../../utils/tool-filesystem';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

const execAsync = promisify(exec);

/**
 * Tool for testing custom tools in ~/.aglit-ai/tools/<session-id>/<tool-id>/
 * Executes the tool's entry script (main.sh) with provided arguments and captures output.
 * Declarative main.actions flows are surfaced for manual replay instead of direct execution.
 */
export class TestToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_test_tool';
  }

  get name(): string {
    return '1p_agent_builder_test_tool';
  }

  get description(): string {
    return 'Test a custom tool by executing its entry script. Supports three modes: (1) Test specific git commit version using toolId + commitId (uses worktree at versions/v<commit-id>/), (2) Test raw tool definition immediately after creation, (3) Test current version with just toolId. Captures stdout, stderr, and exit code.';
  }

  get shortDescription(): string {
    return 'Test custom tools';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'AI Tools'];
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
        toolId: {
          type: 'string',
          description: 'Tool ID (folder name under ~/.aglit-ai/tools/<session-id>/)'
        },
        commitId: {
          type: 'string',
          description: 'Git commit ID to test. If provided, creates/uses a worktree at versions/v<commit-id>/'
        },
        toolDefinition: {
          type: 'object',
          description: 'Raw tool definition from create_tool for immediate testing (alternative to toolId+commitId)',
          properties: {
            toolPath: { type: 'string', description: 'Path to tool directory' },
            entryPoint: { type: 'string', description: 'Entry script filename (e.g., main.sh)' },
            type: { type: 'string', enum: ['script', 'actions'] }
          }
        },
        action: {
          type: 'string',
          description: 'Action/command to pass to the tool (e.g., "add", "view", "search")'
        },
        args: {
          type: 'object',
          description: 'Arguments to pass to the tool (will be converted to command-line flags)',
          additionalProperties: true
        },
        timeout: {
          type: 'number',
          description: 'Execution timeout in milliseconds (default: 30000)',
          default: 30000
        }
      },
      oneOf: [
        { required: ['toolId'] },
        { required: ['toolDefinition'] }
      ]
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Test execution success status' },
        toolId: { type: 'string', description: 'Tested tool ID' },
        exitCode: { type: 'number', description: 'Process exit code' },
        stdout: { type: 'string', description: 'Standard output' },
        stderr: { type: 'string', description: 'Standard error' },
        executionTime: { type: 'number', description: 'Execution time in milliseconds' }
      },
      required: ['success', 'toolId', 'exitCode', 'stdout', 'stderr']
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { toolId, commitId, toolDefinition, action, args: toolArgs, timeout = 30000 } = args;

      let toolPath: string;
      let entryPoint: any;

      // Handle raw tool definition (immediate testing after create_tool)
      if (toolDefinition) {
        toolPath = toolDefinition.toolPath;
        if (!toolPath) {
          return this.createErrorResult('toolDefinition.toolPath is required');
        }
        entryPoint = {
          type: toolDefinition.type === 'script' ? 'main-sh' : 'main-actions',
          relativePath: toolDefinition.entryPoint || 'main.sh',
          absolutePath: `${toolPath}/${toolDefinition.entryPoint || 'main.sh'}`
        };
      } else {
        // Handle toolId with optional commitId (worktree-based testing)
        if (!toolId) {
          return this.createErrorResult('Either toolId or toolDefinition is required');
        }

        const baseToolPath = resolveToolDirectory(toolId, context?.sessionId);
        if (!baseToolPath) {
          return this.createErrorResult(`Tool not found: ${toolId}. Could not resolve session-scoped directory.`);
        }

        // If commitId provided, use worktree path
        if (commitId) {
          const worktreePath = `${baseToolPath}/versions/v${commitId}`;
          toolPath = worktreePath;
          this.logExecution(`Testing from worktree: ${worktreePath}`);
        } else {
          toolPath = baseToolPath;
        }

        entryPoint = resolveEntryPoint(toolPath);
        if (!entryPoint) {
          return this.createErrorResult(
            `Entry point not found for tool: ${toolId}${commitId ? ` at commit ${commitId}` : ''}. Expected main.sh or main.actions within ${toolPath}.`
          );
        }
      }

      if (entryPoint.type === 'main-actions') {
        return this.createErrorResult(
          'main.actions workflows are declarative and not directly executable. Use the browser tool suite to replay these actions instead of test_tool.'
        );
      }

      // Build command
      let command = `cd "${toolPath}" && `;
      if (entryPoint.type === 'main-sh') {
        command += `./${entryPoint.relativePath}`;
      } else if (entryPoint.type === 'main-js') {
        command += `node ${entryPoint.relativePath}`;
      } else {
        command += `./${entryPoint.relativePath}`;
      }

      if (action) {
        command += ` ${action}`;
      }

      // Convert args object to command-line flags
      if (toolArgs && typeof toolArgs === 'object') {
        for (const [key, value] of Object.entries(toolArgs)) {
          if (value !== null && value !== undefined) {
            const flag = key.length === 1 ? `-${key}` : `--${key}`;
            // Quote values that contain spaces
            const quotedValue = typeof value === 'string' && value.includes(' ')
              ? `"${value}"`
              : value;
            command += ` ${flag} ${quotedValue}`;
          }
        }
      }

      this.logExecution(`Testing tool: ${toolId}`, { command });

      // Execute the tool
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let exitCode = 0;

      try {
        const result = await execAsync(command, {
          timeout,
          cwd: toolPath,
          shell: '/bin/bash'
        });
        stdout = result.stdout;
        stderr = result.stderr;
      } catch (error: any) {
        stdout = error.stdout || '';
        stderr = error.stderr || '';
        exitCode = error.code || 1;
      }

      const executionTime = Date.now() - startTime;

      const identifier = toolId || (toolDefinition ? 'inline-definition' : 'unknown');
      const versionInfo = commitId ? ` (commit: ${commitId})` : '';

      const result = {
        success: exitCode === 0,
        toolId: identifier,
        commitId: commitId || null,
        exitCode,
        stdout,
        stderr,
        executionTime
      };

      this.logExecution('Tool test completed', {
        toolId: identifier,
        commitId,
        exitCode,
        executionTime,
        outputLength: stdout.length
      });

      return this.createSuccessResult(
        result,
        `Test results for "${identifier}"${versionInfo}:\n\n` +
        `Exit Code: ${exitCode}\n` +
        `Execution Time: ${executionTime}ms\n\n` +
        `=== STDOUT ===\n${stdout}\n\n` +
        (stderr ? `=== STDERR ===\n${stderr}\n\n` : '') +
        `Status: ${exitCode === 0 ? '✅ Success' : '❌ Failed'}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to test tool: ${error}`);
    }
  }
}
