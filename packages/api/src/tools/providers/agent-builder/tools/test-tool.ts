import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { exec } from 'child_process';

const execAsync = promisify(exec);

/**
 * Tool for testing custom tools in ~/.aglit-ai/tools/<tool-id>/
 * Executes main.sh with provided arguments and captures output
 */
export class TestToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'test_tool';
  }

  get name(): string {
    return 'Test Tool';
  }

  get description(): string {
    return 'Test an existing custom tool by executing its main.sh script with provided arguments. Captures stdout, stderr, and exit code. Perfect for validating Doordash tools, debugging issues, or verifying tool behavior before deployment.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolId: {
          type: 'string',
          description: 'Tool ID (directory name in ~/.aglit-ai/tools/)'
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
      required: ['toolId']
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
      const { toolId, action, args: toolArgs, timeout = 30000 } = args;

      if (!toolId) {
        return this.createErrorResult('toolId is required');
      }

      const homeDir = process.env.HOME || process.env.USERPROFILE || '';
      const toolsDir = path.join(homeDir, '.aglit-ai', 'tools');
      const toolPath = path.join(toolsDir, toolId);
      const mainShPath = path.join(toolPath, 'main.sh');

      // Verify tool exists
      if (!fs.existsSync(toolPath)) {
        return this.createErrorResult(`Tool not found: ${toolId}. Path: ${toolPath}`);
      }

      if (!fs.existsSync(mainShPath)) {
        return this.createErrorResult(`main.sh not found for tool: ${toolId}. Path: ${mainShPath}`);
      }

      // Build command
      let command = `cd "${toolPath}" && ./main.sh`;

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

      const result = {
        success: exitCode === 0,
        toolId,
        exitCode,
        stdout,
        stderr,
        executionTime
      };

      this.logExecution('Tool test completed', {
        toolId,
        exitCode,
        executionTime,
        outputLength: stdout.length
      });

      return this.createSuccessResult(
        result,
        `Test results for "${toolId}":\n\n` +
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
