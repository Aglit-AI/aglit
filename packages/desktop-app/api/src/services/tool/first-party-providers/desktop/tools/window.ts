import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { DesktopCloseTool } from './close';
import { DesktopMenuStructureTool } from './get-menu-structure';
import { GetDisplaysTool } from './get-displays';
import { DesktopScreenshotTool } from './screenshot';
import { DesktopSelectMenuItemTool } from './select-menu-item';
import { DesktopSetBoundsTool } from './set-window-bounds';
import { StartRecordingTool } from './start-recording';
import { StopRecordingTool } from './stop-recording';
import { DesktopViewTool } from './view-application';

type DesktopWindowAction =
  | 'list'
  | 'get'
  | 'view'
  | 'screenshot'
  | 'update_bounds'
  | 'close'
  | 'get_menu'
  | 'select_menu'
  | 'get_displays'
  | 'start_recording'
  | 'stop_recording';

const normalizeAppId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractMetaPayload = (result: CallToolResult): Record<string, any> => {
  const meta = (result._meta ?? {}) as Record<string, any>;
  if (meta.data && typeof meta.data === 'object') {
    return meta.data as Record<string, any>;
  }
  return meta;
};

const attachResult = (result: CallToolResult, payload: Record<string, any>): CallToolResult => {
  if (result.isError) {
    return result;
  }
  const meta = (result._meta ?? {}) as Record<string, any>;
  return {
    ...result,
    _meta: {
      ...meta,
      result: payload,
    },
  };
};

const normalizeWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
};

export class DesktopWindowTool extends BaseDesktopTool {
  private readonly viewTool: DesktopViewTool;
  private readonly screenshotTool: DesktopScreenshotTool;
  private readonly setBoundsTool: DesktopSetBoundsTool;
  private readonly closeTool: DesktopCloseTool;
  private readonly menuTool: DesktopMenuStructureTool;
  private readonly selectMenuTool: DesktopSelectMenuItemTool;
  private readonly getDisplaysTool: GetDisplaysTool;
  private readonly startRecordingTool: StartRecordingTool;
  private readonly stopRecordingTool: StopRecordingTool;

  constructor(desktopService: DesktopService) {
    super(desktopService);
    this.viewTool = new DesktopViewTool(desktopService);
    this.screenshotTool = new DesktopScreenshotTool(desktopService);
    this.setBoundsTool = new DesktopSetBoundsTool(desktopService);
    this.closeTool = new DesktopCloseTool(desktopService);
    this.menuTool = new DesktopMenuStructureTool(desktopService);
    this.selectMenuTool = new DesktopSelectMenuItemTool(desktopService);
    this.getDisplaysTool = new GetDisplaysTool(desktopService);
    this.startRecordingTool = new StartRecordingTool(desktopService);
    this.stopRecordingTool = new StopRecordingTool(desktopService);
  }

  get id(): string {
    return 'p1_desktop_window';
  }

  get name(): string {
    return 'p1_desktop_window';
  }

  get displayName(): string {
    return 'Desktop Window';
  }

  get description(): string {
    return 'Manage desktop windows. Actions: list, get, view, screenshot, update_bounds, close, get_menu, select_menu, get_displays, start_recording, stop_recording.';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): string[] {
    return ['list', 'get', 'view', 'screenshot', 'get_menu', 'get_displays'];
  }

  validateArgs(args: any): void {
    const action = args?.action as DesktopWindowAction | undefined;
    if (!action) {
      throw new Error('action is required');
    }
    if (!normalizeAppId(args?.appId)) {
      throw new Error('appId is required');
    }
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = args.action as DesktopWindowAction;
    const appId = normalizeAppId(args.appId);

    switch (action) {
      case 'list': {
        if (!appId || appId === 'desktop') {
          return this.createErrorResult('appId is required for list action');
        }
        const windows = await this.desktopService.getWindows(appId);
        const output = {
          success: true,
          operation: 'listed',
          windows: windows.map(window => ({
            windowId: window.id !== undefined ? String(window.id) : undefined,
            title: window.title ?? undefined,
            bounds: window.bounds ?? undefined,
          })),
        };
        const result = this.createSuccessResult(output);
        return {
          ...result,
          _meta: {
            ...(result._meta ?? {}),
            appId,
          },
        };
      }

      case 'get': {
        if (!appId || appId === 'desktop') {
          return this.createErrorResult('appId is required for get action');
        }
        const windows = await this.desktopService.getWindows(appId);
        const targetId = normalizeWindowId(args.windowId);
        const targetTitle = typeof args.windowTitle === 'string' ? args.windowTitle.trim() : '';
        const window =
          windows.find(w => (targetId ? String(w.id) === targetId : false)) ||
          windows.find(w => (targetTitle ? w.title === targetTitle : false));
        if (!window) {
          return this.createErrorResult('Window not found');
        }
        const output = {
          success: true,
          operation: 'retrieved',
          window: {
            windowId: window.id !== undefined ? String(window.id) : undefined,
            title: window.title ?? undefined,
            bounds: window.bounds ?? undefined,
          },
        };
        const result = this.createSuccessResult(output);
        return {
          ...result,
          _meta: {
            ...(result._meta ?? {}),
            appId,
            windowId: window.id !== undefined ? String(window.id) : undefined,
          },
        };
      }

      case 'view': {
        const viewResult = await this.viewTool.execute({ ...args, action: undefined }, context);
        const meta = extractMetaPayload(viewResult);
        return attachResult(viewResult, {
          success: !viewResult.isError,
          operation: 'viewed',
          windows: meta.windows ?? meta.displays ?? undefined,
          screenshotPath: meta.screenshotPath ?? undefined,
        });
      }

      case 'screenshot': {
        const screenshotResult = await this.screenshotTool.execute(
          { ...args, action: undefined },
          context
        );
        const meta = extractMetaPayload(screenshotResult);
        return attachResult(screenshotResult, {
          success: !screenshotResult.isError,
          operation: 'screenshot',
          screenshotPath: meta.screenshotPath ?? meta.path ?? undefined,
          width: meta.width ?? undefined,
          height: meta.height ?? undefined,
        });
      }

      case 'update_bounds': {
        const boundsResult = await this.setBoundsTool.execute(
          { ...args, action: undefined },
          context
        );
        const meta = extractMetaPayload(boundsResult);
        return attachResult(boundsResult, {
          success: !boundsResult.isError,
          operation: 'updated',
          bounds: meta.bounds ?? meta.newBounds ?? undefined,
        });
      }

      case 'close': {
        const closeResult = await this.closeTool.execute({ ...args, action: undefined }, context);
        return attachResult(closeResult, {
          success: !closeResult.isError,
          operation: 'closed',
        });
      }

      case 'get_menu': {
        const menuResult = await this.menuTool.execute({ ...args, action: undefined }, context);
        const meta = extractMetaPayload(menuResult);
        return attachResult(menuResult, {
          success: !menuResult.isError,
          operation: 'menu_retrieved',
          menus: meta.menus ?? undefined,
        });
      }

      case 'select_menu': {
        const selectResult = await this.selectMenuTool.execute(
          { ...args, action: undefined },
          context
        );
        const meta = extractMetaPayload(selectResult);
        return attachResult(selectResult, {
          success: !selectResult.isError,
          operation: 'menu_selected',
          menuPath: meta.menuPath ?? args.menuPath ?? undefined,
        });
      }

      case 'get_displays': {
        const displayResult = await this.getDisplaysTool.execute({});
        const meta = extractMetaPayload(displayResult);
        return attachResult(displayResult, {
          success: !displayResult.isError,
          operation: 'displays_listed',
          displays: meta.displays ?? undefined,
          primaryDisplay: meta.primaryDisplay ?? undefined,
        });
      }

      case 'start_recording': {
        const startResult = await this.startRecordingTool.execute(
          { ...args, action: undefined },
          context
        );
        const meta = extractMetaPayload(startResult);
        return attachResult(startResult, {
          success: !startResult.isError,
          operation: 'recording_started',
          recordingId: meta.recordingId ?? undefined,
          filePath: meta.filePath ?? meta.outputPath ?? undefined,
        });
      }

      case 'stop_recording': {
        const stopResult = await this.stopRecordingTool.execute(
          { ...args, action: undefined },
          context
        );
        const meta = extractMetaPayload(stopResult);
        return attachResult(stopResult, {
          success: !stopResult.isError,
          operation: 'recording_stopped',
          filePath: meta.filePath ?? meta.outputPath ?? undefined,
          duration: meta.duration ?? undefined,
        });
      }

      default:
        return this.createErrorResult(`Invalid action: ${action}`);
    }
  }
}
