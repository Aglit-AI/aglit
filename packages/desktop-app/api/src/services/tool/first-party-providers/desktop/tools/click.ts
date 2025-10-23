import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { ClickType } from '../types';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Click tool - clicks at specific coordinates on the desktop
 */
export class ClickTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_click';
  }

  get name(): string {
    return '1p_desktop_click';
  }

  get description(): string {
    return 'Click at specific coordinates within a macOS application window. Requires bundleId to scope clicks to a particular app. Optionally provide a windowId from `1p_desktop_view_application` so clicks can target dialogs or secondary windows. Works in background with minimal disruption to the user.';
  }

  get shortDescription(): string {
    return 'Click in app window';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to click in (e.g., "com.apple.reminders", "com.apple.mail"). Required to scope click to specific app.',
        },
        x: {
          type: 'number',
          description:
            'X coordinate. Defaults to screen coordinates; set coordinateSystem to "window" to treat this as a window-relative coordinate.',
        },
        y: {
          type: 'number',
          description:
            'Y coordinate. Defaults to screen coordinates; set coordinateSystem to "window" to treat this as a window-relative coordinate.',
        },
        clickType: {
          type: 'string',
          enum: ['left', 'right', 'double'],
          description: 'Type of click to perform (default: left)',
          default: 'left',
        },
        windowId: {
          type: 'number',
          description:
            'Optional window ID from `1p_desktop_view_application`. When provided, the click will be scoped to that window (useful for dialogs and popovers).',
        },
        coordinateSystem: {
          type: 'string',
          enum: ['screen', 'window'],
          description:
            'Interpretation of the coordinates. "screen" uses absolute screen coordinates; "window" uses coordinates relative to the specified windowId. Defaults to "screen" unless windowId is provided.',
          default: 'screen',
        },
      },
      required: ['bundleId', 'x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }

    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.x < 0 || args.y < 0) {
      throw new Error('x and y must be non-negative');
    }

    if (args.clickType && !['left', 'right', 'double'].includes(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double');
    }

    if (args.windowId !== undefined) {
      const normalized = this.normalizeWindowId(args.windowId);
      if (normalized === undefined) {
        throw new Error(
          'windowId must be a positive identifier (number or "window:<id>") when provided'
        );
      }
    }

    if (args.coordinateSystem && !['screen', 'window'].includes(args.coordinateSystem)) {
      throw new Error('coordinateSystem must be either "screen" or "window"');
    }

    if (args.coordinateSystem === 'window' && args.windowId === undefined) {
      throw new Error('coordinateSystem "window" requires a windowId');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const originalWindowId = args.windowId;
      const windowId = this.normalizeWindowId(originalWindowId);
      const coordinateSystem: 'screen' | 'window' =
        (args.coordinateSystem as 'screen' | 'window' | undefined) ??
        (windowId !== undefined ? 'window' : 'screen');
      const inputX = args.x;
      const inputY = args.y;
      const clickType: ClickType = args.clickType || 'left';

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(bundleId);

      const initiatedByUser = args?.initiatedBy === 'user';
      const interactionSource = initiatedByUser ? 'user' : 'automation';

      let targetWindow =
        windowId !== undefined ? await this.desktopService.getWindowById(windowId, bundleId) : null;

      if (windowId !== undefined && !targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          bundleId,
          appName,
          windowId: originalWindowId ?? windowId,
          coordinateSystem,
          x: inputX,
          y: inputY,
        });
      }

      let screenX = inputX;
      let screenY = inputY;
      let windowBounds = targetWindow?.bounds ?? null;

      if (targetWindow && coordinateSystem === 'window') {
        windowBounds = targetWindow.bounds;
        if (
          inputX < 0 ||
          inputY < 0 ||
          inputX >= windowBounds.width ||
          inputY >= windowBounds.height
        ) {
          return this.formatErrorResult(
            `Window-relative coordinates must be within the window bounds (width ${windowBounds.width}, height ${windowBounds.height})`,
            {
              bundleId,
              appName,
              windowId,
              coordinateSystem,
              x: inputX,
              y: inputY,
              bounds: windowBounds,
            }
          );
        }

        screenX = windowBounds.x + inputX;
        screenY = windowBounds.y + inputY;
      }

      // Validate coordinates are within screen bounds
      const validation = await this.desktopService.validateCoordinates(screenX, screenY);
      if (!validation.valid) {
        let errorMsg = validation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
        if (validation.suggestedBounds) {
          const bounds = validation.suggestedBounds;
          errorMsg +=
            `\n\nValid coordinate range:\n` +
            `X: ${bounds.minX} to ${bounds.maxX}\n` +
            `Y: ${bounds.minY} to ${bounds.maxY}`;
        }
        return this.formatErrorResult(errorMsg, {
          bundleId,
          appName,
          x: screenX,
          y: screenY,
          coordinateSystem,
          windowId,
          validation,
        });
      }

      const buildCoordinateSummary = () =>
        coordinateSystem === 'window' && windowBounds
          ? `window (${inputX}, ${inputY}) → screen (${screenX}, ${screenY})`
          : `screen (${screenX}, ${screenY})`;
      let coordinateSummary = buildCoordinateSummary();

      console.log(
        `🖱️  [Click] ${appName}${
          originalWindowId ? ` window ${originalWindowId}` : windowId ? ` window ${windowId}` : ''
        } at ${coordinateSummary} - type: ${clickType}`
      );

      // Use executeWithFocusPreservation to minimize user disruption
      let windowFocused = false;
      const method = await this.executeWithFocusPreservation(async () => {
        if (targetWindow) {
          windowFocused = await this.desktopService.focusWindow(
            bundleId,
            targetWindow.id,
            targetWindow.ownerName || appName
          );

          if (!windowFocused) {
            console.warn(
              `⚠️  [Click] Unable to focus window ${targetWindow.id} for ${appName}. Proceeding with best-effort click.`
            );
          } else {
            const refreshed = await this.desktopService.getWindowById(targetWindow.id, bundleId);
            if (refreshed) {
              targetWindow = refreshed;
              windowBounds = refreshed.bounds;
              if (coordinateSystem === 'window') {
                screenX = windowBounds.x + inputX;
                screenY = windowBounds.y + inputY;
                coordinateSummary = buildCoordinateSummary();
                const revalidation = await this.desktopService.validateCoordinates(
                  screenX,
                  screenY
                );
                if (!revalidation.valid) {
                  let errorMsg = revalidation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
                  if (revalidation.suggestedBounds) {
                    const bounds = revalidation.suggestedBounds;
                    errorMsg +=
                      `\n\nValid coordinate range:\n` +
                      `X: ${bounds.minX} to ${bounds.maxX}\n` +
                      `Y: ${bounds.minY} to ${bounds.maxY}`;
                  }
                  throw new Error(errorMsg);
                }
              }
            }
          }
        }

        // Prefer Hammerspoon for non-invasive pointer control
        const hasHammerspoon = await this.desktopService.hasHammerspoon();
        if (hasHammerspoon) {
          try {
            await this.performHammerspoonClick(bundleId, screenX, screenY, clickType);
            console.log(`✅ [Click] Click performed using Hammerspoon`);
            return 'hammerspoon';
          } catch (hError: any) {
            console.warn(
              `⚠️  [Click] Hammerspoon click failed, falling back:`,
              hError?.message || hError
            );
          }
        }

        // Try cliclick next for robust multi-monitor support
        const hasCliclick = await this.desktopService.hasCliclick();

        if (hasCliclick) {
          await this.performCliclickClick(bundleId, screenX, screenY, clickType);
          console.log(`✅ [Click] Click performed using cliclick`);
          return 'cliclick';
        }

        await this.performAppleScriptClick(bundleId, screenX, screenY, clickType);
        console.log(`✅ [Click] Click performed using AppleScript`);
        console.log(
          `ℹ️  [Click] For better multi-monitor support, install cliclick: brew install cliclick`
        );
        return 'applescript';
      });

      let screenshot = null;
      if (targetWindow) {
        try {
          screenshot = await this.captureWindowScreenshot(targetWindow, context, {
            appName,
            bundleId,
            recordLatest: true,
          });
        } catch (error: any) {
          console.warn(
            `⚠️  [Click] Failed to capture targeted window ${targetWindow.id}:`,
            error?.message || error
          );
        }
      }

      if (!screenshot) {
        screenshot = await this.captureApplicationScreenshot(bundleId, context, {
          appName,
        });
      }

      windowBounds = targetWindow?.bounds ?? windowBounds;
      coordinateSummary = buildCoordinateSummary();

      const result = this.formatSuccessResult(
        `Click performed in ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${bundleId}\n` +
          (windowId ? `**Window ID:** ${windowId}\n` : '') +
          `**Type:** ${clickType}\n` +
          `**Method:** ${method}\n` +
          `**Coordinate System:** ${coordinateSystem}\n` +
          `**Coordinates:** ${coordinateSummary}\n` +
          (windowFocused ? `**Window Focused:** Yes\n` : '') +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : '') +
          `\n\n✨ **Focus preserved** - User's current window restored after click` +
          (windowFocused ? `\n🔍 Target window was brought to front before clicking` : '') +
          (screenshot?.sessionAssetUri
            ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``
            : ''),
        {
          bundleId,
          appBundleId: bundleId,
          appName,
          x: screenX,
          y: screenY,
          clickType,
          method,
          hasHammerspoon: method === 'hammerspoon',
          hasCliclick: method === 'cliclick',
          coordinateSystem,
          coordinateSummary,
          screenCoordinates: { x: screenX, y: screenY },
          windowCoordinates: coordinateSystem === 'window' ? { x: inputX, y: inputY } : undefined,
          windowId: originalWindowId ?? windowId,
          windowFocused,
          windowBounds,
          timestamp: new Date().toISOString(),
          desktopAppleBundleId: bundleId,
          latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
        },
        {
          bundleId,
          appName,
          windowId,
          coordinateSystem,
          screenCoordinates: { x: screenX, y: screenY },
          action: 'click',
          source: interactionSource,
        }
      );

      return result;
    } catch (error: any) {
      console.error(`❌ [Click] Error:`, error);

      let errorMessage = error.message || ERROR_MESSAGES.CLICK_FAILED;

      // Provide more helpful error messages for common issues
      if (errorMessage.includes('timed out')) {
        errorMessage = `Click operation timed out. The app may be unresponsive.\n\n**Troubleshooting:**\n- Make sure ${args.bundleId || 'the app'} is running and responsive\n- Try taking a screenshot first to verify the app is available\n- Check if the app requires special permissions`;
      }

      return this.formatErrorResult(errorMessage, {
        bundleId: args.bundleId,
        x: args.x,
        y: args.y,
        clickType: args.clickType,
      });
    }
  }

  /**
   * Perform click using cliclick
   * Note: cliclick doesn't support app-specific clicks, so we briefly activate the app first
   */
  private async performCliclickClick(
    bundleId: string,
    x: number,
    y: number,
    clickType: ClickType
  ): Promise<void> {
    // Activate the app briefly so cliclick can click in it
    const activateScript = `tell application id "${bundleId}" to activate`;
    await this.executeAppleScript(activateScript);

    // Small delay to ensure app is active
    await new Promise(resolve => setTimeout(resolve, 100));

    let command: string;

    switch (clickType) {
      case 'right':
        command = `rc:${x},${y}`;
        break;
      case 'double':
        command = `dc:${x},${y}`;
        break;
      case 'left':
      default:
        command = `c:${x},${y}`;
        break;
    }

    await this.executeCliclick(command);
  }

  /**
   * Perform click using AppleScript (fallback)
   * Targets specific app by bundle ID
   */
  private async performAppleScriptClick(
    bundleId: string,
    x: number,
    y: number,
    clickType: ClickType
  ): Promise<void> {
    // Activate the app first so click goes to it
    const activateScript = `tell application id "${bundleId}" to activate`;
    await this.executeAppleScript(activateScript);

    // Small delay to ensure app is active
    await new Promise(resolve => setTimeout(resolve, 100));

    let script: string;

    switch (clickType) {
      case 'right':
        script = `
          tell application "System Events"
            click at {${x}, ${y}} holding {control down}
          end tell
        `.trim();
        break;
      case 'double':
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
            delay 0.1
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
      case 'left':
      default:
        script = `
          tell application "System Events"
            click at {${x}, ${y}}
          end tell
        `.trim();
        break;
    }

    await this.executeAppleScript(script);
  }

  /**
   * Perform click using Hammerspoon CLI
   */
  private async performHammerspoonClick(
    bundleId: string,
    x: number,
    y: number,
    clickType: ClickType
  ): Promise<void> {
    const escapedBundleId = this.escapeLuaString(bundleId);
    const point = `{ x = ${x}, y = ${y} }`;

    let clickCommand: string;
    switch (clickType) {
      case 'right':
        clickCommand = `hs.eventtap.rightClick(point)`;
        break;
      case 'double':
        clickCommand = `hs.eventtap.leftClick(point, 2)`;
        break;
      case 'left':
      default:
        clickCommand = `hs.eventtap.leftClick(point)`;
        break;
    }

    const luaLines = [
      `local bundleId = "${escapedBundleId}"`,
      `local originalPosition = hs.mouse.absolutePosition()`,
      `hs.application.launchOrFocusByBundleID(bundleId)`,
      `local app = hs.application.get(bundleId)`,
      `if app then app:activate(true) hs.timer.usleep(200000) end`,
      `local point = ${point}`,
      `hs.mouse.absolutePosition(point)`,
      `${clickCommand}`,
      `hs.timer.usleep(50000)`,
      `if originalPosition then hs.mouse.absolutePosition(originalPosition) end`,
      'return "ok"',
    ];

    const luaScript = luaLines.join('\n');
    await this.executeHammerspoon(luaScript, 15000);
  }
}
