import { CallToolResult } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { ListBrowsersTool } from './list-browsers';
import { NavigateTool } from './navigate';
import { NavigateWithDebuggerTool } from './navigate-with-debugger';
import { NavigateWithNetworkLogsTool } from './navigate-with-network-logs';

@singleton()
export class BrowserSessionTool extends BaseTool {
  private readonly listBrowsersTool: ListBrowsersTool;
  private readonly navigateTool: NavigateTool;
  private readonly navigateWithDebuggerTool: NavigateWithDebuggerTool;
  private readonly navigateWithNetworkLogsTool: NavigateWithNetworkLogsTool;

  constructor() {
    super();
    this.listBrowsersTool = container.resolve(ListBrowsersTool);
    this.navigateTool = container.resolve(NavigateTool);
    this.navigateWithDebuggerTool = container.resolve(NavigateWithDebuggerTool);
    this.navigateWithNetworkLogsTool = container.resolve(NavigateWithNetworkLogsTool);
  }

  get id(): string {
    return 'p1_browser_session';
  }

  get name(): string {
    return 'p1_browser_session';
  }

  get autoExecute(): string[] {
    return ['list'];
  }

  private runTool(
    tool: {
      validateArgs?: (args: any) => void;
      execute: (
        args: Record<string, any>,
        context?: ToolExecutionContext
      ) => Promise<CallToolResult>;
    },
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    tool.validateArgs?.(args);
    return tool.execute(args, context);
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const operation = args.operation as string | undefined;
    if (!operation) {
      return this.createErrorResult('operation is required');
    }

    switch (operation) {
      case 'list':
        return await this.runTool(this.listBrowsersTool, args, context);
      case 'navigate':
        return await this.runTool(this.navigateTool, args, context);
      case 'navigate_with_debugger':
        return await this.runTool(this.navigateWithDebuggerTool, args, context);
      case 'navigate_with_network_logs':
        return await this.runTool(this.navigateWithNetworkLogsTool, args, context);
      default:
        return this.createErrorResult(
          `Invalid operation: ${operation}. Use list, navigate, navigate_with_debugger, or navigate_with_network_logs.`
        );
    }
  }
}
