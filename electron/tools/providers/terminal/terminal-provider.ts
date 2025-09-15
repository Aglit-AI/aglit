/**
 * Terminal Tool Provider
 * Main provider class for terminal operations including command execution and file operations
 */

import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { injectable } from 'tsyringe';
import { ExecuteCommandTool } from './tools/execute-command.js';

@injectable()
export class TerminalProvider implements ToolProvider {
  name = 'Terminal';
  requiresAuth = false;

  private executeCommandTool: ExecuteCommandTool;

  constructor() {
    // Initialize tool instance
    this.executeCommandTool = new ExecuteCommandTool();

    console.log('🔧 [TERMINAL-PROVIDER] Initialized with command execution');
  }

  getTools(): Tool[] {
    return [
      this.executeCommandTool.getToolDefinition()
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log(`🖥️  [TERMINAL-PROVIDER] Executing tool: ${toolName}`);

      switch (toolName) {
        case 'execute_command':
          return await this.executeCommandTool.execute(args, context);

        default:
          throw new Error(`Unknown terminal tool: ${toolName}`);
      }
    } catch (error: any) {
      console.error(`❌ [TERMINAL-PROVIDER] Tool execution failed: ${toolName}`, error);

      return {
        content: [{
          type: 'text',
          text: `**Terminal Tool Error**

**Tool:** ${toolName}
**Error:** ${error.message}

Please check:
- Tool parameters are correct
- Required permissions are available
- System resources are sufficient

If the issue persists, try running the operation manually in your terminal.`
        }],
        isError: true,
        _meta: {
          toolName,
          provider: 'Terminal',
          error: error.message
        }
      };
    }
  }

  /**
   * Get running processes from the execute command tool
   */
  public getRunningProcesses() {
    return this.executeCommandTool.getRunningProcesses();
  }

  /**
   * Kill a specific process
   */
  public killProcess(pid: number, signal: string = 'SIGTERM'): boolean {
    return this.executeCommandTool.killProcess(pid, signal);
  }

  /**
   * Clean up all resources
   */
  public cleanup(): void {
    console.log('🧹 [TERMINAL-PROVIDER] Cleaning up resources');
    this.executeCommandTool.cleanup();
  }
}