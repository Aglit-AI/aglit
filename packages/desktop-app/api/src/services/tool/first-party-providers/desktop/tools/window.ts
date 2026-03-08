import { execSync } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../constants';
import { DesktopClickTool } from './click';
import { DesktopCloseTool } from './close';
import { DragTool } from './drag';
import { DesktopFocusWindowTool } from './focus-window';
import { GetCursorPositionTool } from './get-cursor-position';
import { DesktopMenuStructureTool } from './get-menu-structure';
import { GetDisplaysTool } from './get-displays';
import { ListOpenApplicationsTool } from './list-open-applications';
import { MoveCursorTool } from './move-cursor';
import { DesktopOpenApplicationTool } from './open-application';
import { DesktopScreenshotTool } from './screenshot';
import { DesktopScrollTool } from './scroll';
import { DesktopSelectMenuItemTool } from './select-menu-item';
import { DesktopSetBoundsTool } from './set-window-bounds';
import { StartRecordingTool } from './start-recording';
import { StopRecordingTool } from './stop-recording';
import { DesktopKeyTool } from './key';
import { DesktopTypeTool } from './type';
import { DesktopViewTool } from './view-application';
import { DesktopAccessibilityTreeTool } from './get-accessibility-tree';

/**
 * Check for macOS Gatekeeper dialogs (e.g., "App downloaded from Internet" prompts)
 * that may be blocking an app from launching. These dialogs are owned by CoreServicesUIAgent,
 * not by the app itself, so they won't appear in the app's window list.
 *
 * Returns dialog info if a Gatekeeper dialog is found that mentions the given app name.
 */
function checkForGatekeeperDialog(appDisplayName: string): {
  found: boolean;
  dialogText?: string;
  buttons?: string[];
} | null {
  if (process.platform !== 'darwin') {
    return null;
  }

  try {
    // Use AppleScript to check CoreServicesUIAgent for dialogs
    const script = `
tell application "System Events"
  set dialogInfo to ""
  set agentProcesses to every process whose name is "CoreServicesUIAgent"
  repeat with p in agentProcesses
    set windowList to every window of p
    repeat with w in windowList
      try
        set allElements to entire contents of w
        repeat with elem in allElements
          try
            set elemValue to value of elem as text
            if elemValue is not "" and elemValue is not "missing value" then
              set dialogInfo to dialogInfo & elemValue & "|||"
            end if
          end try
        end repeat
      end try
    end repeat
  end repeat
  return dialogInfo
end tell`;

    const result = execSync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`, {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();

    if (!result) {
      return null;
    }

    const parts = result.split('|||').filter(p => p.trim().length > 0);
    if (parts.length === 0) {
      return null;
    }

    // Check if any dialog text mentions the app name
    const appNameLower = appDisplayName.toLowerCase();
    const dialogTexts: string[] = [];
    const buttons: string[] = [];

    for (const part of parts) {
      const trimmed = part.trim();
      // Common button names in Gatekeeper dialogs
      if (['Open', 'Cancel', 'OK', 'Show in Finder', 'Move to Trash'].includes(trimmed)) {
        buttons.push(trimmed);
      } else if (trimmed.length > 0) {
        dialogTexts.push(trimmed);
      }
    }

    // Check if the dialog mentions the app
    const dialogText = dialogTexts.join(' ');
    if (dialogText.toLowerCase().includes(appNameLower)) {
      return {
        found: true,
        dialogText,
        buttons,
      };
    }

    return null;
  } catch {
    // Ignore errors - dialog detection is best-effort
    return null;
  }
}

/**
 * Extract app display name from bundle ID (e.g., "com.meridian.desktop" -> "Meridian")
 */
function getAppDisplayNameFromBundleId(bundleId: string): string {
  // Try to get from last component of bundle ID
  const parts = bundleId.split('.');
  if (parts.length > 0) {
    const lastPart = parts[parts.length - 1];
    // Handle common suffixes like "desktop", "staging", "app"
    if (
      ['desktop', 'staging', 'app', 'macos', 'mac'].includes(lastPart.toLowerCase()) &&
      parts.length > 1
    ) {
      return parts[parts.length - 2];
    }
    return lastPart;
  }
  return bundleId;
}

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
  | 'accessibility'
  | 'start_recording'
  | 'stop_recording'
  | 'restart_capture_helper'
  // Input actions (merged from p1_desktop_input)
  | 'click'
  | 'key'
  | 'type'
  | 'scroll'
  | 'drag'
  | 'move_cursor'
  | 'get_cursor_position'
  // App actions (merged from p1_desktop_app)
  | 'open'
  | 'focus'
  | 'list_apps';

function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

const normalizeAppId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeAppName = (value: unknown): string | undefined => {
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
      ...payload,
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

const normalizeAppSelectorToken = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9]/g, '');

const buildAppSelectorCandidates = (value: string | undefined | null): string[] => {
  if (typeof value !== 'string') {
    return [];
  }

  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return [];
  }

  const normalizedPath = trimmed.replace(/\//g, '\\');
  const basename = normalizedPath.split('\\').pop() ?? normalizedPath;
  const basenameWithoutExtension = basename.replace(/\.[a-z0-9]+$/i, '');
  const compact = normalizeAppSelectorToken(trimmed);
  const basenameCompact = normalizeAppSelectorToken(basenameWithoutExtension);
  const parts = trimmed
    .split(/[\s._-]+/)
    .map(part => part.trim())
    .filter(Boolean);

  const candidates = new Set<string>([
    trimmed,
    normalizedPath,
    basename,
    basenameWithoutExtension,
    compact,
    basenameCompact,
  ]);

  if (parts.length > 1) {
    candidates.add(parts[parts.length - 1]);
    candidates.add(normalizeAppSelectorToken(parts[parts.length - 1]));
    candidates.add(parts.slice(1).join(' '));
    candidates.add(normalizeAppSelectorToken(parts.slice(1).join('')));
  }

  return Array.from(candidates).filter(Boolean);
};

const matchesAppSelector = (
  targetCandidates: string[],
  ...rawValues: Array<string | undefined | null>
): boolean => {
  const haystacks = rawValues.flatMap(value => buildAppSelectorCandidates(value));
  if (haystacks.length === 0 || targetCandidates.length === 0) {
    return false;
  }

  return targetCandidates.some(target =>
    haystacks.some(
      candidate => candidate === target || candidate.includes(target) || target.includes(candidate)
    )
  );
};

const AGLIT_APP_ID = 'ai.aglit.desktop';
const DEV_APP_ID = (process.env.AGLIT_DEV_BUNDLE_ID || '').toLowerCase();
const ELECTRON_DEV_APP_ID = 'com.github.electron';

const isAglitWindow = (win: {
  appId?: string;
  ownerName?: string;
  ownerProcessId?: number;
  title?: string;
}): boolean => {
  const appIdLower = win.appId?.toLowerCase() ?? '';
  const ownerLower = win.ownerName?.toLowerCase() ?? '';
  const titleLower = win.title?.toLowerCase() ?? '';
  const normalizedAppId = appIdLower.replace(/\//g, '\\');

  // Strong signal on Windows: Aglit overlay windows belong to our own process.
  if (typeof win.ownerProcessId === 'number' && win.ownerProcessId === process.pid) {
    return true;
  }
  if (appIdLower === AGLIT_APP_ID) return true;
  if (DEV_APP_ID && appIdLower === DEV_APP_ID) return true;
  if (appIdLower === ELECTRON_DEV_APP_ID) return true;
  if (ownerLower === 'electron') return true;
  if (normalizedAppId.includes('\\aglit ai.exe')) return true;
  if (ownerLower === 'aglit ai' || ownerLower === 'aglit') return true;
  if (titleLower.includes('aglit session')) return true;
  return false;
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
  private readonly accessibilityTool: DesktopAccessibilityTreeTool;
  // Input tools (merged from p1_desktop_input)
  private readonly clickTool: DesktopClickTool;
  private readonly keyTool: DesktopKeyTool;
  private readonly typeTool: DesktopTypeTool;
  private readonly scrollTool: DesktopScrollTool;
  private readonly dragTool: DragTool;
  private readonly moveCursorTool: MoveCursorTool;
  private readonly cursorPositionTool: GetCursorPositionTool;
  // App tools (merged from p1_desktop_app)
  private readonly openTool: DesktopOpenApplicationTool;
  private readonly focusTool: DesktopFocusWindowTool;
  private readonly listAppsTool: ListOpenApplicationsTool;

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
    this.accessibilityTool = new DesktopAccessibilityTreeTool(desktopService);
    // Input tools
    this.clickTool = new DesktopClickTool(desktopService);
    this.keyTool = new DesktopKeyTool(desktopService);
    this.typeTool = new DesktopTypeTool(desktopService);
    this.scrollTool = new DesktopScrollTool(desktopService);
    this.dragTool = new DragTool(desktopService);
    this.moveCursorTool = new MoveCursorTool(desktopService);
    this.cursorPositionTool = new GetCursorPositionTool(desktopService);
    // App tools
    this.openTool = new DesktopOpenApplicationTool(desktopService);
    this.focusTool = new DesktopFocusWindowTool(desktopService);
    this.listAppsTool = new ListOpenApplicationsTool(desktopService);
  }

  get id(): string {
    return 'p1_desktop';
  }

  get name(): string {
    return 'p1_desktop';
  }

  get displayName(): string {
    return 'Desktop';
  }

  get description(): string {
    return 'Desktop automation tool. Actions: list, get, view, screenshot, update_bounds, close, get_menu, select_menu, get_displays, accessibility, start_recording, stop_recording, restart_capture_helper, click, key, type, scroll, drag, move_cursor, get_cursor_position, open, focus, list_apps. appId is platform-specific: macOS uses bundle ID, while Windows/Linux use process name or executable path. Focus is mainly for bringing an app to the foreground so the user can see it; view/screenshot do not require focus, and click/type/scroll already handle focus when needed.';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  private async resolveFrontmostApp(): Promise<{ appId: string; windowId?: number } | null> {
    try {
      const windows = await this.desktopService.getWindows();
      if (!windows || windows.length === 0) {
        return null;
      }

      const nonAglitWindows = windows
        .filter(win => (win.appId || win.ownerName) && !isAglitWindow(win))
        .sort((a, b) => (a.zOrderIndex ?? 999) - (b.zOrderIndex ?? 999));
      const frontmost = nonAglitWindows[0] ?? null;

      const appIdentifier = frontmost?.appId || frontmost?.ownerName;
      if (!appIdentifier) {
        return null;
      }

      const windowId =
        typeof frontmost.id === 'number'
          ? frontmost.id
          : typeof frontmost.numericId === 'number'
            ? frontmost.numericId
            : undefined;

      return { appId: appIdentifier, windowId };
    } catch (error) {
      console.warn('⚠️ [DesktopWindow] Failed to resolve frontmost app:', error);
      return null;
    }
  }

  private resolveWindowNumericId(window: { id?: number; numericId?: number }): number | undefined {
    if (typeof window.id === 'number' && Number.isFinite(window.id)) {
      return window.id;
    }
    if (typeof window.numericId === 'number' && Number.isFinite(window.numericId)) {
      return window.numericId;
    }
    return undefined;
  }

  private async resolveAppByName(
    appName: string,
    requestedWindowId?: string
  ): Promise<{ appId: string; windowId?: number } | null> {
    try {
      const targetCandidates = buildAppSelectorCandidates(appName);
      if (targetCandidates.length === 0) {
        return null;
      }

      const windows = await this.desktopService.getWindows();
      const matches = windows.filter(window => {
        return matchesAppSelector(targetCandidates, window.ownerName, window.appId);
      });

      if (matches.length > 0) {
        const requestedNumericId =
          requestedWindowId !== undefined ? Number.parseInt(requestedWindowId, 10) : Number.NaN;
        if (Number.isFinite(requestedNumericId)) {
          const byRequestedId = matches.find(window => {
            const numericId = this.resolveWindowNumericId(window);
            return numericId === requestedNumericId;
          });
          if (byRequestedId) {
            const appIdentifier = byRequestedId.appId || byRequestedId.ownerName;
            if (appIdentifier) {
              return {
                appId: appIdentifier,
                windowId: this.resolveWindowNumericId(byRequestedId),
              };
            }
          }
        }

        const bestWindow = matches.slice().sort((a, b) => {
          if (a.isFrontmost !== b.isFrontmost) {
            return a.isFrontmost ? -1 : 1;
          }
          const zA = a.zOrderIndex ?? Number.MAX_SAFE_INTEGER;
          const zB = b.zOrderIndex ?? Number.MAX_SAFE_INTEGER;
          if (zA !== zB) {
            return zA - zB;
          }
          const areaA = (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0);
          const areaB = (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0);
          return areaB - areaA;
        })[0];

        const appIdentifier = bestWindow?.appId || bestWindow?.ownerName;
        if (appIdentifier) {
          return {
            appId: appIdentifier,
            windowId: this.resolveWindowNumericId(bestWindow),
          };
        }
      }

      const runningApps = (await this.desktopService.listRunningApplications()) ?? [];
      const matchedApp = runningApps.find(app => {
        return matchesAppSelector(targetCandidates, app.name, app.appId);
      });
      if (matchedApp?.appId) {
        return { appId: matchedApp.appId };
      }

      return null;
    } catch (error) {
      console.warn('⚠️ [DesktopWindow] Failed to resolve appName selector:', error);
      return null;
    }
  }

  validateArgs(args: any): void {
    const action = args?.action as DesktopWindowAction | undefined;
    if (!action) {
      throw new Error('action is required');
    }
    // These actions don't require appId - they operate at screen/system level
    const actionsWithoutAppId: DesktopWindowAction[] = [
      'accessibility',
      'get_menu',
      'view',
      'screenshot',
      'list',
      'get_cursor_position',
      'get_displays',
      'list_apps',
      'start_recording',
      'stop_recording',
      'restart_capture_helper',
    ];
    if (!actionsWithoutAppId.includes(action) && !normalizeAppId(args?.appId)) {
      // focus and open also accept appName (and focus accepts windowTitle/windowId)
      const hasAppName = typeof args?.appName === 'string' && args.appName.trim().length > 0;
      if (action === 'focus') {
        const hasWindowTitle =
          typeof args?.windowTitle === 'string' && args.windowTitle.trim().length > 0;
        const hasWindowId = normalizeWindowId(args?.windowId) !== undefined;
        if (!hasAppName && !hasWindowTitle && !hasWindowId) {
          throw new Error(
            'Provide at least one selector (appId, appName, windowTitle, or windowId) to focus a window.'
          );
        }
      } else if (action === 'open') {
        if (!hasAppName) {
          throw new Error('appId or appName is required');
        }
      } else {
        throw new Error('appId is required');
      }
    }
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as DesktopWindowAction;
    let appId = normalizeAppId(args.appId);
    const appName = normalizeAppName(args.appName);
    const normalizedWindowId = normalizeWindowId(args.windowId);
    const appSelectorActions =
      action === 'view' ||
      action === 'screenshot' ||
      action === 'get_menu' ||
      action === 'accessibility';

    if (!appId && appName && appSelectorActions) {
      const appSelection = await this.resolveAppByName(appName, normalizedWindowId);
      if (!appSelection?.appId) {
        return this.createErrorResult(
          `No application matched appName "${appName}". Use p1_desktop action="list_apps" to inspect available appId values.`
        );
      }
      appId = appSelection.appId;
      args.appId = appId;
      if (normalizedWindowId === undefined && appSelection.windowId !== undefined) {
        args.windowId = String(appSelection.windowId);
      }
    }

    if (!appId && appSelectorActions) {
      const frontmost = await this.resolveFrontmostApp();
      if (!frontmost) {
        return this.createErrorResult(
          'No frontmost app detected. Ensure a non-Aglit application window is visible.'
        );
      }
      appId = frontmost.appId;
      args.appId = appId;
      if (normalizedWindowId === undefined && frontmost.windowId !== undefined) {
        args.windowId = String(frontmost.windowId);
      }
    }

    switch (action) {
      case 'list': {
        if (!appId) {
          const listResult = await this.listAppsTool.execute({}, context);
          const meta = extractMetaPayload(listResult);
          const apps = (meta.apps ?? meta.applications) as unknown[] | undefined;
          return attachResult(listResult, {
            success: !listResult.isError,
            operation: 'listed',
            apps,
            count: Array.isArray(apps) ? apps.length : undefined,
          });
        }
        if (appId === 'desktop') {
          return this.createErrorResult('appId is required for list action');
        }
        const windows = await this.desktopService.getWindows(appId);

        // If no windows found, check for Gatekeeper dialogs that may be blocking the app
        let systemDialogInfo: { dialogText?: string; buttons?: string[] } | undefined;
        if (windows.length === 0) {
          const appDisplayName = getAppDisplayNameFromBundleId(appId);
          const gatekeeperDialog = checkForGatekeeperDialog(appDisplayName);
          if (gatekeeperDialog?.found) {
            systemDialogInfo = {
              dialogText: gatekeeperDialog.dialogText,
              buttons: gatekeeperDialog.buttons,
            };
          }
        }

        const output: Record<string, unknown> = {
          success: true,
          operation: 'listed',
          windows: windows.map(window => ({
            windowId: window.id !== undefined ? String(window.id) : undefined,
            title: window.title ?? undefined,
            bounds: window.bounds ?? undefined,
          })),
        };

        // Include system dialog info if found
        if (systemDialogInfo) {
          output.systemDialog = {
            type: 'gatekeeper',
            owner: 'CoreServicesUIAgent',
            text: systemDialogInfo.dialogText,
            buttons: systemDialogInfo.buttons,
            note: 'A macOS security dialog is blocking this app. Click "Open" to allow, or "Cancel" to abort.',
          };
        }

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
        const fallbackMeta = (screenshotResult._meta ?? {}) as Record<string, any>;
        return attachResult(screenshotResult, {
          success: !screenshotResult.isError,
          operation: 'screenshot',
          screenshotPath:
            meta.screenshotPath ??
            meta.path ??
            fallbackMeta.screenshotPath ??
            (fallbackMeta.result as any)?.screenshotPath ??
            (fallbackMeta.data as any)?.screenshotPath ??
            undefined,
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

      case 'accessibility': {
        return this.accessibilityTool.execute({ ...args, action: undefined }, context);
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
          recordingId: meta.recordingId ?? meta.pid ?? undefined,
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

      case 'restart_capture_helper': {
        if (!this.desktopService.desktopCapturerService) {
          return this.createErrorResult('Screen capture helper not available.');
        }
        await this.desktopService.desktopCapturerService.restartScreenCaptureHelper();
        return this.createSuccessResult({
          success: true,
          operation: 'restart_capture_helper',
        });
      }

      // Input actions (merged from p1_desktop_input)
      case 'click': {
        return this.clickTool.execute({ ...args, action: undefined }, context);
      }

      case 'key': {
        return this.keyTool.execute({ ...args, action: undefined }, context);
      }

      case 'type': {
        return this.typeTool.execute({ ...args, action: undefined }, context);
      }

      case 'scroll': {
        return this.scrollTool.execute({ ...args, action: undefined }, context);
      }

      case 'drag': {
        return this.dragTool.execute({ ...args, action: undefined });
      }

      case 'move_cursor': {
        return this.moveCursorTool.execute({ ...args, action: undefined });
      }

      case 'get_cursor_position': {
        const cursorResult = await this.cursorPositionTool.execute(args);
        const meta = extractMetaPayload(cursorResult);
        return attachResult(cursorResult, {
          success: !cursorResult.isError,
          operation: 'cursor_position',
          x: meta.x ?? undefined,
          y: meta.y ?? undefined,
        });
      }

      // App actions (merged from p1_desktop_app)
      case 'open': {
        return this.openTool.execute({ ...args, action: undefined }, context);
      }

      case 'focus': {
        return this.focusTool.execute({ ...args, action: undefined }, context);
      }

      case 'list_apps': {
        return this.listAppsTool.execute({}, context);
      }

      default:
        return assertNever(action);
    }
  }
}
