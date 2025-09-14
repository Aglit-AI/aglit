/**
 * Terminal Tool Provider
 * Main provider class for terminal operations including command execution and file operations
 */

import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { injectable } from 'tsyringe';
import { ExecuteCommandTool } from './tools/execute-command.js';
import { ReadFileTool, WriteFileTool, SearchFilesTool, ListDirectoryTool } from './tools/file-operations.js';

@injectable()
export class TerminalProvider implements ToolProvider {
  name = 'Terminal';
  requiresAuth = false;

  private executeCommandTool: ExecuteCommandTool;
  private readFileTool: ReadFileTool;
  private writeFileTool: WriteFileTool;
  private searchFilesTool: SearchFilesTool;
  private listDirectoryTool: ListDirectoryTool;

  constructor() {
    // Initialize all tool instances
    this.executeCommandTool = new ExecuteCommandTool();
    this.readFileTool = new ReadFileTool();
    this.writeFileTool = new WriteFileTool();
    this.searchFilesTool = new SearchFilesTool();
    this.listDirectoryTool = new ListDirectoryTool();

    console.log('🔧 [TERMINAL-PROVIDER] Initialized with command execution and file operations');
  }

  getTools(): Tool[] {
    return [
      this.executeCommandTool.getToolDefinition(),
      this.readFileTool.getToolDefinition(),
      this.writeFileTool.getToolDefinition(),
      this.searchFilesTool.getToolDefinition(),
      this.listDirectoryTool.getToolDefinition()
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

        case 'read_file':
          return await this.readFileTool.execute(args, context);

        case 'write_file':
          return await this.writeFileTool.execute(args, context);

        case 'search_files':
          return await this.searchFilesTool.execute(args, context);

        case 'list_directory':
          return await this.listDirectoryTool.execute(args, context);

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