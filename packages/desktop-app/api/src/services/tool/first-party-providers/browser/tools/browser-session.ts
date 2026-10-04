import { CallToolResult } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { BrowserCheckDownloadProgressTool } from './browser-check-download-progress-tool';
import { BrowserDownloadTool } from './browser-download-tool';
import { AddScriptTool } from './add-script';
import { UpdateScriptTool } from './update-script';
import { BrowserClickTool } from './click';
import { BrowserPressKeyTool } from './press-key';
import { BrowserSelectOptionTool } from './select-option';
import { CloseTabTool } from './close-tab';
import { ExecuteJavaScriptTool } from './execute-javascript';
import { ListBrowsersTool } from './list-browsers';
import { ListTabsTool } from './list-tabs';
import { ListWindowsTool } from './list-windows';
import { ListHistoryTool } from './list-history';
import { AttachDebuggerTool } from './attach-debugger';
import { NavigateTool } from './navigate';
import { NavigateWithDebuggerTool } from './navigate-with-debugger';
import { NavigateWithNetworkLogsTool } from './navigate-with-network-logs';
import { OpenTabTool } from './open-tab';
import { BrowserSelectFileTool } from './select-file';
import { BrowserScrollTool } from './scroll';
import { SwitchTabTool } from './switch-tab';
import { BrowserTypeTextTool } from './type-text';
import { BrowserViewTool } from './view';
import { ViewBrowserLogsTool } from './view-logs';
import { ViewAssetsTool } from './view-assets';
import { DiscoverCapabilitiesTool } from './discover-capabilities';
import { QueryDomTool } from './query-dom';
import { BrowserGetStateTool } from './get-state';
import { BrowserVideoRecordingTool } from './browser-video-recording';

type BrowserSessionOperation =
  | 'list'
  | 'navigate'
  | 'attach_debugger'
  | 'navigate_with_debugger'
  | 'navigate_with_network_logs'
  | 'execute_javascript'
  | 'discover_capabilities'
  | 'query_dom'
  | 'get_state'
  | 'add_script'
  | 'update_script'
  | 'list_windows'
  | 'list_tabs'
  | 'list_history'
  | 'open_tab'
  | 'close_tab'
  | 'switch_tab'
  | 'click'
  | 'press_key'
  | 'select_option'
  | 'scroll'
  | 'type_text'
  | 'view'
  | 'view_logs'
  | 'view_assets'
  | 'select_file'
  | 'download_file'
  | 'check_download_progress'
  | 'start_video_recording'
  | 'stop_video_recording';

function assertNever(x: never): never {
  throw new Error(`Unexpected browser session operation: ${x}`);
}

@singleton()
export class BrowserSessionTool extends BaseTool {
  private readonly listBrowsersTool: ListBrowsersTool;
  private readonly navigateTool: NavigateTool;
  private readonly attachDebuggerTool: AttachDebuggerTool;
  private readonly navigateWithDebuggerTool: NavigateWithDebuggerTool;
  private readonly navigateWithNetworkLogsTool: NavigateWithNetworkLogsTool;
  private readonly executeJavaScriptTool: ExecuteJavaScriptTool;
  private readonly discoverCapabilitiesTool: DiscoverCapabilitiesTool;
  private readonly queryDomTool: QueryDomTool;
  private readonly getStateTool: BrowserGetStateTool;
  private readonly addScriptTool: AddScriptTool;
  private readonly updateScriptTool: UpdateScriptTool;
  private readonly clickTool: BrowserClickTool;
  private readonly pressKeyTool: BrowserPressKeyTool;
  private readonly selectOptionTool: BrowserSelectOptionTool;
  private readonly listWindowsTool: ListWindowsTool;
  private readonly listTabsTool: ListTabsTool;
  private readonly listHistoryTool: ListHistoryTool;
  private readonly openTabTool: OpenTabTool;
  private readonly closeTabTool: CloseTabTool;
  private readonly switchTabTool: SwitchTabTool;
  private readonly scrollTool: BrowserScrollTool;
  private readonly typeTextTool: BrowserTypeTextTool;
  private readonly viewTool: BrowserViewTool;
  private readonly viewLogsTool: ViewBrowserLogsTool;
  private readonly viewAssetsTool: ViewAssetsTool;
  private readonly selectFileTool: BrowserSelectFileTool;
  private readonly downloadTool: BrowserDownloadTool;
  private readonly checkDownloadProgressTool: BrowserCheckDownloadProgressTool;
  private readonly videoRecordingTool: BrowserVideoRecordingTool;

  constructor() {
    super();
    this.listBrowsersTool = container.resolve(ListBrowsersTool);
    this.navigateTool = container.resolve(NavigateTool);
    this.attachDebuggerTool = container.resolve(AttachDebuggerTool);
    this.navigateWithDebuggerTool = container.resolve(NavigateWithDebuggerTool);
    this.navigateWithNetworkLogsTool = container.resolve(NavigateWithNetworkLogsTool);
    this.executeJavaScriptTool = container.resolve(ExecuteJavaScriptTool);
    this.discoverCapabilitiesTool = container.resolve(DiscoverCapabilitiesTool);
    this.queryDomTool = container.resolve(QueryDomTool);
    this.getStateTool = container.resolve(BrowserGetStateTool);
    this.addScriptTool = container.resolve(AddScriptTool);
    this.updateScriptTool = container.resolve(UpdateScriptTool);
    this.clickTool = container.resolve(BrowserClickTool);
    this.pressKeyTool = container.resolve(BrowserPressKeyTool);
    this.selectOptionTool = container.resolve(BrowserSelectOptionTool);
    this.listWindowsTool = container.resolve(ListWindowsTool);
    this.listTabsTool = container.resolve(ListTabsTool);
    this.listHistoryTool = container.resolve(ListHistoryTool);
    this.openTabTool = container.resolve(OpenTabTool);
    this.closeTabTool = container.resolve(CloseTabTool);
    this.switchTabTool = container.resolve(SwitchTabTool);
    this.scrollTool = container.resolve(BrowserScrollTool);
    this.typeTextTool = container.resolve(BrowserTypeTextTool);
    this.viewTool = container.resolve(BrowserViewTool);
    this.viewLogsTool = container.resolve(ViewBrowserLogsTool);
    this.viewAssetsTool = container.resolve(ViewAssetsTool);
    this.selectFileTool = container.resolve(BrowserSelectFileTool);
    this.downloadTool = container.resolve(BrowserDownloadTool);
    this.checkDownloadProgressTool = container.resolve(BrowserCheckDownloadProgressTool);
    this.videoRecordingTool = container.resolve(BrowserVideoRecordingTool);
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
      case 'attach_debugger':
        return await this.runTool(this.attachDebuggerTool, args, context);
      case 'navigate_with_debugger':
        return await this.runTool(this.navigateWithDebuggerTool, args, context);
      case 'navigate_with_network_logs':
        return await this.runTool(this.navigateWithNetworkLogsTool, args, context);
      case 'execute_javascript':
        return await this.runTool(this.executeJavaScriptTool, args, context);
      case 'discover_capabilities':
        return await this.runTool(this.discoverCapabilitiesTool, args, context);
      case 'query_dom':
        return await this.runTool(this.queryDomTool, args, context);
      case 'get_state':
        return await this.runTool(this.getStateTool, args, context);
      case 'add_script':
        return await this.runTool(this.addScriptTool, args, context);
      case 'update_script':
        return await this.runTool(this.updateScriptTool, args, context);
      case 'list_windows':
        return await this.runTool(this.listWindowsTool, args, context);
      case 'list_tabs':
        return await this.runTool(this.listTabsTool, args, context);
      case 'list_history':
        return await this.runTool(this.listHistoryTool, args, context);
      case 'open_tab':
        return await this.runTool(this.openTabTool, args, context);
      case 'close_tab':
        return await this.runTool(this.closeTabTool, args, context);
      case 'switch_tab':
        return await this.runTool(this.switchTabTool, args, context);
      case 'click':
        return await this.runTool(this.clickTool, args, context);
      case 'press_key':
        return await this.runTool(this.pressKeyTool, args, context);
      case 'select_option':
        return await this.runTool(this.selectOptionTool, args, context);
      case 'scroll':
        return await this.runTool(this.scrollTool, args, context);
      case 'type_text':
        return await this.runTool(this.typeTextTool, args, context);
      case 'view':
        return await this.runTool(this.viewTool, args, context);
      case 'view_logs':
        return await this.runTool(this.viewLogsTool, args, context);
      case 'view_assets':
        return await this.runTool(this.viewAssetsTool, args, context);
      case 'select_file':
        return await this.runTool(this.selectFileTool, args, context);
      case 'download_file':
        return await this.runTool(this.downloadTool, args, context);
      case 'check_download_progress':
        return await this.runTool(this.checkDownloadProgressTool, args, context);
      case 'start_video_recording':
      case 'stop_video_recording':
        return await this.runTool(this.videoRecordingTool, args, context);
      default:
        return assertNever(action);
    }
  }
}
