import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { DesktopCloseTool } from './close';
import { DesktopFocusWindowTool } from './focus-window';
import { DesktopOpenApplicationTool } from './open-application';
import { ListOpenApplicationsTool } from './list-open-applications';

type DesktopAppAction = 'list' | 'get' | 'open' | 'close' | 'focus';

function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

type AppSummary = {
  appId?: string;
  appName?: string;
  pid?: number;
  windows?: Array<{ windowId?: string; title?: string }>;
};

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

export class DesktopAppTool extends BaseDesktopTool {
  private readonly listTool: ListOpenApplicationsTool;
  private readonly openTool: DesktopOpenApplicationTool;
  private readonly closeTool: DesktopCloseTool;
  private readonly focusTool: DesktopFocusWindowTool;

  constructor(desktopService: DesktopService) {
    super(desktopService);
    this.listTool = new ListOpenApplicationsTool(desktopService);
    this.openTool = new DesktopOpenApplicationTool(desktopService);
    this.closeTool = new DesktopCloseTool(desktopService);
    this.focusTool = new DesktopFocusWindowTool(desktopService);
  }

  get id(): string {
    return 'p1_desktop_app';
  }

  get name(): string {
    return 'p1_desktop_app';
  }

  get displayName(): string {
    return 'Desktop App';
  }

  get description(): string {
    return 'Manage desktop applications. Actions: list, get, open, close, focus.';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): string[] {
    return ['list', 'get'];
  }

  validateArgs(args: any): void {
    const action = args?.action as DesktopAppAction | undefined;
    if (!action) {
      throw new Error('action is required');
    }
    if (!normalizeAppId(args?.appId)) {
      throw new Error('appId is required');
    }
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const action = args.action as DesktopAppAction;
    const appId = normalizeAppId(args.appId);

    switch (action) {
      case 'list': {
        const listResult = await this.listTool.execute({}, context);
        const data = extractMetaPayload(listResult);
        const apps = Array.isArray(data.applications)
          ? data.applications
          : Array.isArray(data.apps)
            ? data.apps
            : [];
        return attachResult(listResult, {
          success: !listResult.isError,
          operation: 'listed',
          apps,
          count: apps.length,
        });
      }

      case 'get': {
        if (!appId || appId === 'all') {
          return this.createErrorResult('appId is required for get action');
        }
        const running = (await this.desktopService.listRunningApplications()) ?? [];
        const match = running.find(
          app => typeof app.appId === 'string' && app.appId.toLowerCase() === appId.toLowerCase()
        );
        if (!match) {
          return this.createErrorResult(`Application not found: ${appId}`);
        }
        const windows = await this.desktopService.getWindows(appId).catch(() => []);
        const app: AppSummary = {
          appId,
          appName: match.name,
          windows: windows.map(window => ({
            windowId: window.id !== undefined ? String(window.id) : undefined,
            title: window.title ?? undefined,
          })),
        };
        const result = this.createSuccessResult({
          success: true,
          operation: 'retrieved',
          app,
        });
        return {
          ...result,
          _meta: {
            ...(result._meta ?? {}),
            appId,
          },
        };
      }

      case 'open': {
        const openResult = await this.openTool.execute({ ...args, action: undefined }, context);
        const meta = extractMetaPayload(openResult);
        const app: AppSummary = {
          appId: (meta.appId as string) ?? appId,
          appName: (meta.appName as string) ?? args.appName,
          pid: typeof meta.pid === 'number' ? meta.pid : undefined,
          windows: Array.isArray(meta.windowIds)
            ? meta.windowIds.map((id: string) => ({ windowId: id }))
            : undefined,
        };
        return attachResult(openResult, {
          success: !openResult.isError,
          operation: 'opened',
          app,
          focusedWindowId: meta.windowId ?? undefined,
        });
      }

      case 'close': {
        const closeResult = await this.closeTool.execute({ ...args, action: undefined }, context);
        const meta = extractMetaPayload(closeResult);
        const app: AppSummary = {
          appId: (meta.appId as string) ?? appId,
          appName: (meta.appName as string) ?? args.appName,
        };
        return attachResult(closeResult, {
          success: !closeResult.isError,
          operation: 'closed',
          app,
        });
      }

      case 'focus': {
        const focusResult = await this.focusTool.execute({ ...args, action: undefined }, context);
        const meta = extractMetaPayload(focusResult);
        const app: AppSummary = {
          appId: (meta.appId as string) ?? appId,
          appName: (meta.appName as string) ?? args.appName,
        };
        return attachResult(focusResult, {
          success: !focusResult.isError,
          operation: 'focused',
          app,
          focusedWindowId: meta.windowId ?? args.windowId ?? undefined,
        });
      }

      default:
        return assertNever(action);
    }
  }
}
