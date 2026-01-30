import { CallToolResult } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { BrowserCheckDownloadProgressTool } from './browser-check-download-progress-tool';
import { BrowserDownloadTool } from './browser-download-tool';
import { AddScriptTool } from './add-script';
import { UpdateScriptTool } from './update-script';
import { CloseTabTool } from './close-tab';
import { ExecuteJavaScriptTool } from './execute-javascript';
import { ListBrowsersTool } from './list-browsers';
import { ListTabsTool } from './list-tabs';
import { NavigateTool } from './navigate';
import { NavigateWithDebuggerTool } from './navigate-with-debugger';
import { NavigateWithNetworkLogsTool } from './navigate-with-network-logs';
import { OpenTabTool } from './open-tab';
import { BrowserSelectFileTool } from './select-file';
import { SwitchTabTool } from './switch-tab';
import { ViewBrowserLogsTool } from './view-logs';

type BrowserSessionOperation =
  | 'list'
  | 'navigate'
  | 'navigate_with_debugger'
  | 'navigate_with_network_logs'
  | 'execute_javascript'
  | 'add_script'
  | 'update_script'
  | 'list_tabs'
  | 'open_tab'
  | 'close_tab'
  | 'switch_tab'
  | 'view_logs'
  | 'select_file'
  | 'download_file'
  | 'check_download_progress';

function assertNever(x: never): never {
  throw new Error(`Unexpected browser session operation: ${x}`);
}

@singleton()
export class BrowserSessionTool extends BaseTool {
  private readonly listBrowsersTool: ListBrowsersTool;
  private readonly navigateTool: NavigateTool;
  private readonly navigateWithDebuggerTool: NavigateWithDebuggerTool;
  private readonly navigateWithNetworkLogsTool: NavigateWithNetworkLogsTool;
  private readonly executeJavaScriptTool: ExecuteJavaScriptTool;
  private readonly addScriptTool: AddScriptTool;
  private readonly updateScriptTool: UpdateScriptTool;
  private readonly listTabsTool: ListTabsTool;
  private readonly openTabTool: OpenTabTool;
  private readonly closeTabTool: CloseTabTool;
  private readonly switchTabTool: SwitchTabTool;
  private readonly viewLogsTool: ViewBrowserLogsTool;
  private readonly selectFileTool: BrowserSelectFileTool;
  private readonly downloadTool: BrowserDownloadTool;
  private readonly checkDownloadProgressTool: BrowserCheckDownloadProgressTool;

  constructor() {
    super();
    this.listBrowsersTool = container.resolve(ListBrowsersTool);
    this.navigateTool = container.resolve(NavigateTool);
    this.navigateWithDebuggerTool = container.resolve(NavigateWithDebuggerTool);
    this.navigateWithNetworkLogsTool = container.resolve(NavigateWithNetworkLogsTool);
    this.executeJavaScriptTool = container.resolve(ExecuteJavaScriptTool);
    this.addScriptTool = container.resolve(AddScriptTool);
    this.updateScriptTool = container.resolve(UpdateScriptTool);
    this.listTabsTool = container.resolve(ListTabsTool);
    this.openTabTool = container.resolve(OpenTabTool);
    this.closeTabTool = container.resolve(CloseTabTool);
    this.switchTabTool = container.resolve(SwitchTabTool);
    this.viewLogsTool = container.resolve(ViewBrowserLogsTool);
    this.selectFileTool = container.resolve(BrowserSelectFileTool);
    this.downloadTool = container.resolve(BrowserDownloadTool);
    this.checkDownloadProgressTool = container.resolve(BrowserCheckDownloadProgressTool);
  }

  get id(): string {
    return 'p1_browser';
  }

  get name(): string {
    return 'p1_browser';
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
    const action = (args.action ?? args.operation) as BrowserSessionOperation | undefined;
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list':
        return await this.runTool(this.listBrowsersTool, args, context);
      case 'navigate':
        return await this.runTool(this.navigateTool, args, context);
      case 'navigate_with_debugger':
        return await this.runTool(this.navigateWithDebuggerTool, args, context);
      case 'navigate_with_network_logs':
        return await this.runTool(this.navigateWithNetworkLogsTool, args, context);
      case 'execute_javascript':
        return await this.runTool(this.executeJavaScriptTool, args, context);
      case 'add_script':
        return await this.runTool(this.addScriptTool, args, context);
      case 'update_script':
        return await this.runTool(this.updateScriptTool, args, context);
      case 'list_tabs':
        return await this.runTool(this.listTabsTool, args, context);
      case 'open_tab':
        return await this.runTool(this.openTabTool, args, context);
      case 'close_tab':
        return await this.runTool(this.closeTabTool, args, context);
      case 'switch_tab':
        return await this.runTool(this.switchTabTool, args, context);
      case 'view_logs':
        return await this.runTool(this.viewLogsTool, args, context);
      case 'select_file':
        return await this.runTool(this.selectFileTool, args, context);
      case 'download_file':
        return await this.runTool(this.downloadTool, args, context);
      case 'check_download_progress':
        return await this.runTool(this.checkDownloadProgressTool, args, context);
      default:
        return assertNever(action);
    }
  }
}
