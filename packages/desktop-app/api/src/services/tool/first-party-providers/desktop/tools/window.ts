import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

import { CallToolResult } from '@aglit-ai/types';

import type { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../base-desktop-tool';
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
import { DesktopScrollTool } from './scroll';
import { DesktopSelectMenuItemTool } from './select-menu-item';
import { DesktopSetBoundsTool } from './set-window-bounds';
import { StartRecordingTool } from './start-recording';
import { StopRecordingTool } from './stop-recording';
import { DesktopKeyTool } from './key';
import { DesktopTypeTool } from './type';
import { DesktopViewTool } from './view-application';
import { DesktopAccessibilityTreeTool } from './get-accessibility-tree';
import { restartMacWebRtcInputWorker } from '../../../../core/desktop/macos-webrtc-input-worker';

/**
 * Check for macOS Gatekeeper dialogs (e.g., "App downloaded from Internet" prompts)
 * that may be blocking an app from launching. These dialogs are owned by CoreServicesUIAgent,
 * not by the app itself, so they won't appear in the app's window list.
 *
 * Returns dialog info if a Gatekeeper dialog is found that mentions the given app name.
 */
async function checkForGatekeeperDialog(appDisplayName: string): Promise<{
  found: boolean;
  dialogText?: string;
  buttons?: string[];
} | null> {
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

    const { stdout } = await execFileAsync('osascript', ['-e', script], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const result = stdout.trim();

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
  | 'key_press'
  | 'key_down'
  | 'key_up'
  | 'type'
  | 'scroll'
  | 'drag'
  | 'move_cursor'
  | 'get_cursor_position'
  // App actions (merged from p1_desktop_app)
  | 'open'
  | 'focus'
  | 'list_apps'
  | 'resolve_app';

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

const APP_ID_INFERABLE_FROM_WINDOW_ACTIONS = new Set<DesktopWindowAction>([
  'get',
  'view',
  'screenshot',
  'update_bounds',
  'close',
  'get_menu',
  'select_menu',
  'accessibility',
  'click',
  'key',
  'key_press',
  'key_down',
  'key_up',
  'type',
  'scroll',
  'drag',
  'move_cursor',
  'focus',
]);

// Any action that observes or changes a concrete application window must carry the
// exact window identity. Discovery, app creation, display-level capture/recording,
// and cursor inspection are the only intentionally untargeted operations.
const WINDOW_SCOPED_ACTIONS_REQUIRING_WINDOW_ID = new Set<DesktopWindowAction>([
  'get',
  'view',
  'screenshot',
  'update_bounds',
  'close',
  'get_menu',
  'select_menu',
  'accessibility',
  'click',
  'key',
  'key_press',
  'key_down',
  'key_up',
  'type',
  'scroll',
  'drag',
  'move_cursor',
  'focus',
]);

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

  for (const part of parts) {
    if (part === 'exe') {
      continue;
    }
    candidates.add(part);
    candidates.add(normalizeAppSelectorToken(part));
  }

  if (parts.length > 1) {
    const head = parts.slice(0, -1).join(' ');
    const tail = parts.slice(1).join(' ');
    candidates.add(head);
    candidates.add(normalizeAppSelectorToken(head));
    candidates.add(tail);
    candidates.add(normalizeAppSelectorToken(tail));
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

  return targetCandidates.some(target => haystacks.some(candidate => candidate === target));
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
    return 'Desktop automation tool. Actions: list, get, view, screenshot, update_bounds, close, get_menu, select_menu, get_displays, accessibility, start_recording, stop_recording, restart_capture_helper, click, key, type, scroll, drag, move_cursor, get_cursor_position, open, focus, list_apps, resolve_app. appId is platform-specific: macOS uses bundle ID, while Windows/Linux use process name or executable path. If a valid windowId is provided for a window-scoped action, appId is inferred from that window. Use resolve_app or list_apps when you need the exact platform app identifier. View, screenshot, click, key, type, and scroll never activate the target application by default; process-scoped input fails closed when non-activating delivery is unavailable. Use focus only for an explicit user request to activate a window or when the user presses the stream Focus button.';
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
    for (const rawId of [window.id, window.numericId] as unknown[]) {
      const numericId = typeof rawId === 'number' ? rawId : Number(rawId);
      if (Number.isFinite(numericId)) {
        return numericId;
      }
    }
    return undefined;
  }

  private async resolveAppByWindowId(
    windowId: string
  ): Promise<{ appId: string; windowId?: number } | null> {
    const numericWindowId = Number.parseInt(windowId, 10);
    if (!Number.isFinite(numericWindowId)) {
      return null;
    }

    try {
      const window = await this.desktopService.getWindowById(numericWindowId);
      const appIdentifier = window?.appId || window?.ownerName;
      if (!appIdentifier) {
        return null;
      }

      return {
        appId: appIdentifier,
        windowId: this.resolveWindowNumericId(window) ?? numericWindowId,
      };
    } catch (error) {
      console.warn('⚠️ [DesktopWindow] Failed to resolve appId from windowId:', error);
      return null;
    }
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

  private async executeScreenshotAction(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const appId = normalizeAppId(args.appId);
      if (!appId) {
        return this.createErrorResult('appId is required for screenshot action');
      }

      const reason = extractReasonFromArgs(args, 'Screenshot requested');
      const format: 'png' | 'jpg' | 'webp' = args.format || 'png';
      const filename = typeof args.filename === 'string' ? args.filename : undefined;
      const normalizedWindowId = normalizeWindowId(args.windowId);

      if (!normalizedWindowId) {
        return this.createErrorResult('windowId is required for screenshot action');
      }
      const numericWindowId = Number.parseInt(normalizedWindowId, 10);
      if (!Number.isFinite(numericWindowId)) {
        return this.createErrorResult('windowId must be a valid numeric window identifier');
      }

      const appName = await this.getAppNameFromBundleId(appId);
      const targetWindow = await this.desktopService.getWindowById(numericWindowId, appId);
      if (!targetWindow) {
        return this.formatErrorResult('Window not found', {
          appId,
          windowId: normalizedWindowId,
          appName,
        });
      }

      const capture = await this.captureWindowScreenshot(targetWindow, context, {
        appName,
        appId,
        format,
        filename,
        recordLatest: true,
      });

      const screenshotPath = capture?.screenshotPath;
      if (!capture || !screenshotPath) {
        return this.formatErrorResult(
          `No visible windows found for ${appName || appId}. Ensure the application is open and Screen Recording permission is enabled for Aglit AI, then try again.`,
          {
            appId,
            appName,
            windowId: normalizedWindowId,
            desktopAppleBundleId: appId,
          }
        );
      }

      const summaryLines = [
        `📷 **${reason}**`,
        `✅ Captured "${capture.windowTitle || 'Untitled'}" from ${capture.appName} (${appId}).`,
        `**Bounds:** x:${capture.bounds.x}, y:${capture.bounds.y}, width:${capture.bounds.width}, height:${capture.bounds.height}`,
        `**Screenshot:** \`${screenshotPath}\``,
        'Use this screenshot to verify the current UI state before taking additional actions.',
      ];

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = timestampIso.substring(11, 19);
      const metadata = {
        action: 'visual_analysis',
        visualTarget: 'app',
        reason,
        appId,
        appName: capture.appName,
        windowId: capture.windowId,
        windowTitle: capture.windowTitle,
        bounds: capture.bounds,
        format: capture.format,
        screenshotPath,
        desktopAppleBundleId: appId,
        timestamp: timestampIso,
        streamLabel,
      };

      const baseResult = this.formatSuccessResult(summaryLines.join('\n'), undefined, metadata);
      const content = Array.isArray(baseResult.content) ? [...baseResult.content] : [];
      const screenshotSessionUri =
        capture.screenshotSessionAssetUri ??
        this.toSessionAssetUri(screenshotPath) ??
        screenshotPath;
      content.push({
        type: 'resource_link',
        name: capture.windowTitle || capture.appName || 'Screenshot',
        uri: screenshotSessionUri,
        description: capture.windowTitle || capture.appName || 'Application screenshot',
        _meta: {
          'x-type-subtype': 'image',
          sessionAssetUri: screenshotSessionUri,
          screenshotPath,
          desktopAppleBundleId: appId,
          appId,
          appName: capture.appName,
          windowId: capture.windowId,
        },
      });

      return {
        ...baseResult,
        content,
      };
    } catch (error: any) {
      console.error('❌ [DesktopWindow] Screenshot action failed:', error);
      const message =
        error?.message && typeof error.message === 'string'
          ? error.message
          : 'Failed to capture screenshot';
      return this.formatErrorResult(message, {
        appId: args?.appId,
        desktopAppleBundleId: args?.appId,
      });
    }
  }

  private async executeResolveAppAction(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const requestedAppName = normalizeAppName(args.appName) ?? normalizeAppId(args.appId);
      const requestedWindowId = normalizeWindowId(args.windowId);
      if (!requestedAppName) {
        return this.createErrorResult('appName is required for resolve_app action');
      }

      const targetCandidates = buildAppSelectorCandidates(requestedAppName);
      if (targetCandidates.length === 0) {
        return this.createErrorResult(`Could not derive lookup tokens from "${requestedAppName}".`);
      }

      const runningApps = (await this.desktopService.listRunningApplications()) ?? [];
      const allWindows = await this.desktopService.getWindows();
      const matchedWindows = allWindows.filter(window =>
        matchesAppSelector(targetCandidates, window.ownerName, window.appId)
      );
      const matchedApps = runningApps.filter(app =>
        matchesAppSelector(targetCandidates, app.name, app.appId)
      );

      if (matchedApps.length === 0 && matchedWindows.length === 0) {
        return this.createErrorResult(
          `No application matched "${requestedAppName}". Use p1_desktop action="list_apps" to inspect available app identifiers.`
        );
      }

      let matchedApp = matchedApps.slice().sort((a, b) => {
        if (a.frontmost !== b.frontmost) {
          return a.frontmost ? -1 : 1;
        }
        if ((a.hidden ?? false) !== (b.hidden ?? false)) {
          return a.hidden ? 1 : -1;
        }
        return a.name.localeCompare(b.name);
      })[0];

      const requestedNumericId =
        requestedWindowId !== undefined ? Number.parseInt(requestedWindowId, 10) : Number.NaN;
      if (Number.isFinite(requestedNumericId)) {
        const requestedWindow = matchedWindows.find(window => {
          const numericId = this.resolveWindowNumericId(window);
          return numericId === requestedNumericId;
        });
        if (requestedWindow) {
          matchedApp =
            matchedApps.find(app => app.appId === requestedWindow.appId) ??
            matchedApps.find(app => app.name === requestedWindow.ownerName) ??
            matchedApp;
        }
      }

      const resolvedAppId = matchedApp?.appId ?? matchedWindows[0]?.appId;
      const windowsSource = resolvedAppId
        ? matchedWindows.filter(window => window.appId === resolvedAppId)
        : matchedWindows;

      const windows = windowsSource.map(window => ({
        windowId: window.id !== undefined ? String(window.id) : undefined,
        title: window.title ?? undefined,
        bounds: window.bounds ?? undefined,
        isFrontmost: window.isFrontmost ?? false,
      }));

      const output = {
        success: true,
        action: 'resolve_app',
        requestedAppName,
        appName: matchedApp?.name ?? matchedWindows[0]?.ownerName ?? requestedAppName,
        appId: resolvedAppId,
        frontmost: matchedApp?.frontmost ?? matchedWindows.some(window => window.isFrontmost),
        hidden: matchedApp?.hidden ?? false,
        windows,
      };

      const result = this.createSuccessResult(output);
      return {
        ...result,
        _meta: {
          ...(result._meta ?? {}),
          ...output,
        },
      };
    } catch (error: any) {
      console.error('❌ [DesktopWindow] resolve_app failed:', error);
      return this.createErrorResult(error?.message || 'Failed to resolve application identifier');
    }
  }

  validateArgs(args: any): void {
    const action = args?.action as DesktopWindowAction | undefined;
    if (!action) {
      throw new Error('action is required');
    }
    if (WINDOW_SCOPED_ACTIONS_REQUIRING_WINDOW_ID.has(action)) {
      const windowId = normalizeWindowId(args?.windowId);
      const hasExplicitDisplayTarget =
        action === 'view' &&
        (typeof args?.display === 'number' ||
          (typeof args?.display === 'string' && args.display.trim().length > 0));
      const hasExplicitDesktopTarget = normalizeAppId(args?.appId) === 'desktop' &&
        (action === 'view' || action === 'key' || (action === 'click' && args.coordinateSystem === 'screen'));
      if (hasExplicitDisplayTarget || hasExplicitDesktopTarget) {
        return;
      }
      if (windowId === undefined || !/^\d+$/.test(windowId)) {
        throw new Error(
          `windowId is required for p1_desktop action "${action}" and must be a valid numeric window identifier`
        );
      }
    }
    // These actions don't require appId - they operate at screen/system level
    const actionsWithoutAppId: DesktopWindowAction[] = [
      'accessibility',
      'get_menu',
      'view',
      'screenshot',
      'list',
      'get_cursor_position',
      'move_cursor',
      'get_displays',
      'list_apps',
      'resolve_app',
      'start_recording',
      'stop_recording',
      'restart_capture_helper',
    ];
    if (!actionsWithoutAppId.includes(action) && !normalizeAppId(args?.appId)) {
      // focus and open also accept appName (and focus accepts windowTitle/windowId)
      const hasAppName = typeof args?.appName === 'string' && args.appName.trim().length > 0;
      const hasWindowId = normalizeWindowId(args?.windowId) !== undefined;
      const canInferAppIdFromWindow =
        hasWindowId && APP_ID_INFERABLE_FROM_WINDOW_ACTIONS.has(action);
      if (action === 'open') {
        if (!hasAppName) {
          throw new Error('appId or appName is required');
        }
      } else if (canInferAppIdFromWindow) {
        return;
      } else {
        throw new Error('appId is required unless windowId identifies the target window');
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

    if (
      !appId &&
      normalizedWindowId !== undefined &&
      APP_ID_INFERABLE_FROM_WINDOW_ACTIONS.has(action)
    ) {
      const appSelection = await this.resolveAppByWindowId(normalizedWindowId);
      if (!appSelection?.appId) {
        return this.createErrorResult(
          `No application matched windowId "${normalizedWindowId}". Use p1_desktop action="list" to inspect available windowId values.`
        );
      }
      appId = appSelection.appId;
      args.appId = appId;
      if (appSelection.windowId !== undefined) {
        args.windowId = String(appSelection.windowId);
      }
    }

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
          const gatekeeperDialog = await checkForGatekeeperDialog(appDisplayName);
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
        const screenshotResult = await this.executeScreenshotAction(args, context);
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
        await restartMacWebRtcInputWorker();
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

      case 'key_press': {
        return this.keyTool.execute(
          { ...args, action: undefined, event: args.event ?? 'press' },
          context
        );
      }

      case 'key_down': {
        return this.keyTool.execute(
          { ...args, action: undefined, event: args.event ?? 'down' },
          context
        );
      }

      case 'key_up': {
        return this.keyTool.execute(
          { ...args, action: undefined, event: args.event ?? 'up' },
          context
        );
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
        return this.moveCursorTool.execute({ ...args, action: undefined }, context);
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

      case 'resolve_app': {
        const resolveResult = await this.executeResolveAppAction(args);
        const meta = extractMetaPayload(resolveResult);
        return attachResult(resolveResult, {
          success: !resolveResult.isError,
          operation: 'app_resolved',
          appId: meta.appId ?? undefined,
          appName: meta.appName ?? undefined,
          windows: meta.windows ?? undefined,
        });
      }

      default:
        return assertNever(action);
    }
  }
}
