import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { WindowRecordingService } from '../../../../core/window/window-recording-service';
import {
  enumerateWindows,
  getWindowById,
  getWindowIdentity,
  listRunningApplications,
} from '../../../../core/window';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type DesktopSessionAction =
  | 'list'
  | 'get'
  | 'running_applications'
  | 'windows'
  | 'windows_sck'
  | 'capture_window';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

@singleton()
export class DesktopSessionTool extends BaseTool {
  constructor(
    @inject(DesktopService) private readonly desktopService: DesktopService,
    @inject(WindowRecordingService)
    private readonly desktopCapturerService: WindowRecordingService
  ) {
    super();
  }

  get id(): string {
    return 'p1_system_desktop_session';
  }

  get description(): string {
    return 'Manage desktop sessions and window captures for the UI.';
  }

  get shortDescription(): string {
    return 'Desktop session utilities';
  }

  get categories(): string[] {
    return ['System', 'Desktop'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args?.action as DesktopSessionAction | undefined;
    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: list, get, running_applications, windows, windows_sck, capture_window.'
      );
    }

    // Exhaustive switch ensures all actions are handled
    switch (action) {
      case 'list':
        return this.listSessions(args);
      case 'get':
        return this.getSession(args);
      case 'running_applications':
        return this.listRunningApps();
      case 'windows':
        return this.listWindows(args);
      case 'windows_sck':
        return this.listWindowsViaScreenCaptureKit(args);
      case 'capture_window':
        return this.captureWindow(args);
      default:
        // TypeScript will error here if any DesktopSessionAction is not handled
        return assertNever(action);
    }
  }

  private async listSessions(args: Record<string, any>): Promise<CallToolResult> {
    const agentId = typeof args.agentId === 'string' ? args.agentId : undefined;
    const sessions = agentId
      ? this.desktopService.getAgentSessions(agentId)
      : this.desktopService.getAllSessions();

    return this.createSuccessResult(
      { success: true, sessions },
      'system',
      `Loaded ${sessions.length} desktop sessions.`
    );
  }

  private async getSession(args: Record<string, any>): Promise<CallToolResult> {
    const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
    const agentId = typeof args.agentId === 'string' ? args.agentId : '';

    if (!sessionId || !agentId) {
      return this.createErrorResult('sessionId and agentId are required for get.');
    }

    const session = this.desktopService.getSession(sessionId, agentId);
    if (!session) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    return this.createSuccessResult(
      { success: true, session },
      'system',
      `Loaded desktop session ${sessionId}.`
    );
  }

  private async listRunningApps(): Promise<CallToolResult> {
    const applications = await listRunningApplications();
    return this.createSuccessResult(
      { success: true, applications },
      'system',
      `Loaded ${applications.length} running applications.`
    );
  }

  private async listWindows(args: Record<string, any>): Promise<CallToolResult> {
    const appId = typeof args.appId === 'string' ? args.appId : undefined;
    const windows = await enumerateWindows(appId ? { appId } : {});
    return this.createSuccessResult(
      { success: true, windows },
      'system',
      `Loaded ${windows.length} windows.`
    );
  }

  private async listWindowsViaScreenCaptureKit(args: Record<string, any>): Promise<CallToolResult> {
    const capturerService = this.desktopCapturerService;
    if (!capturerService) {
      return this.createErrorResult('Window enumeration service not available.');
    }

    const includeOffScreen = args?.includeOffScreen === true;
    const fresh = args?.fresh !== false;

    const result = await capturerService.listWindowsViaScreenCaptureKit({
      includeOffScreen,
      fresh,
    });
    if (!result) {
      return this.createErrorResult('Failed to enumerate windows via ScreenCaptureKit.');
    }

    return this.createSuccessResult(
      {
        success: true,
        windows: result.windows,
        appIcons: result.appIcons,
        source: 'sck',
        fresh,
      },
      'system',
      `Loaded ${result.windows.length} windows via ScreenCaptureKit.`
    );
  }

  private async captureWindow(args: Record<string, any>): Promise<CallToolResult> {
    const appId = typeof args.appId === 'string' ? args.appId : undefined;
    const rawWindowId = args.windowId;
    const normalizedWindowId =
      typeof rawWindowId === 'string'
        ? rawWindowId.trim()
        : typeof rawWindowId === 'number' && Number.isFinite(rawWindowId)
          ? String(rawWindowId)
          : '';

    if (!normalizedWindowId) {
      return this.createErrorResult('windowId is required for capture_window.');
    }

    const windowInfo =
      (await getWindowById(normalizedWindowId)) ||
      (appId ? await getWindowById(`${appId}:${normalizedWindowId}`) : null);
    if (!windowInfo) {
      return this.createErrorResult('Window not found.');
    }

    const identity = await getWindowIdentity(normalizedWindowId);
    const resolvedAppId = identity?.appId ?? windowInfo.appId ?? '';
    const resolvedAppName =
      identity?.appName ?? windowInfo.appName ?? windowInfo.ownerName ?? 'Application';
    const resolvedWindowId = identity?.windowId ?? String(windowInfo.id);
    const resolvedWindowName = identity?.windowName ?? windowInfo.title ?? resolvedAppName;
    const resolvedAppIcon =
      typeof identity?.appIcon === 'string' && identity.appIcon.trim().length > 0
        ? identity.appIcon
        : undefined;

    const capturerService = this.desktopCapturerService;
    if (!capturerService) {
      return this.createErrorResult('Screenshot service not available.');
    }

    const tmpDir = path.join(os.tmpdir(), 'aglit-window-captures');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }

    const timestamp = Date.now();
    const filename = `window-${normalizedWindowId.replace(/[^a-zA-Z0-9-]/g, '_')}-${timestamp}.png`;
    const outputPath = path.join(tmpDir, filename);

    const resolvedBounds = windowInfo.bounds ?? {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    };
    const bounds = {
      x: resolvedBounds?.x ?? 0,
      y: resolvedBounds?.y ?? 0,
      width: resolvedBounds?.width ?? 0,
      height: resolvedBounds?.height ?? 0,
    };

    await capturerService.captureWindowScreenshot(
      {
        id: String(windowInfo.id),
        numericId: windowInfo.windowNumber,
        appId: windowInfo.appId,
        appName: windowInfo.ownerName,
        bounds,
      },
      outputPath,
      {
        format: 'png',
        quality: 90,
        allowFocus: false,
      }
    );

    const imageBuffer = await fs.promises.readFile(outputPath);
    const base64 = imageBuffer.toString('base64');
    fs.promises.unlink(outputPath).catch(() => {});

    return this.createSuccessResult(
      {
        success: true,
        screenshot: {
          data: base64,
          mimeType: 'image/png',
          width: bounds.width,
          height: bounds.height,
          windowTitle: resolvedWindowName,
          windowName: resolvedWindowName,
          appName: resolvedAppName,
          appId: resolvedAppId,
          windowId: resolvedWindowId,
          ...(resolvedAppIcon ? { appIcon: resolvedAppIcon } : {}),
        },
      },
      'system',
      `Captured window ${resolvedWindowName}.`
    );
  }
}
