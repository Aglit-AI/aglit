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
    return 'Click at specific x,y coordinates within a specific application window. Requires bundleId to scope clicks to a particular app. Works in background with minimal disruption to user. Use screenshot to find click coordinates within the app window.';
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
          description: 'Bundle ID of the application to click in (e.g., "com.apple.reminders", "com.apple.mail"). Required to scope click to specific app.',
        },
        x: {
          type: 'number',
          description: 'X coordinate (pixels from left edge of screen - use global coordinates)',
        },
        y: {
          type: 'number',
          description: 'Y coordinate (pixels from top edge of screen - use global coordinates)',
        },
        clickType: {
          type: 'string',
          enum: ['left', 'right', 'double'],
          description: 'Type of click to perform (default: left)',
          default: 'left',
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
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const bundleId: string = args.bundleId;
      const x = args.x;
      const y = args.y;
      const clickType: ClickType = args.clickType || 'left';

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(bundleId);

      // Validate coordinates are within screen bounds
      const validation = await this.desktopService.validateCoordinates(x, y);
      if (!validation.valid) {
        let errorMsg = validation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
        if (validation.suggestedBounds) {
          const bounds = validation.suggestedBounds;
          errorMsg +=
            `\n\nValid coordinate range:\n` +
            `X: ${bounds.minX} to ${bounds.maxX}\n` +
            `Y: ${bounds.minY} to ${bounds.maxY}`;
        }
        return this.formatErrorResult(errorMsg, { bundleId, appName, x, y, validation });
      }

      console.log(`🖱️  [Click] Clicking in ${appName} at (${x}, ${y}) - type: ${clickType}`);

      // Use executeWithFocusPreservation to minimize user disruption
      const method = await this.executeWithFocusPreservation(async () => {
        // Prefer Hammerspoon for non-invasive pointer control
        const hasHammerspoon = await this.desktopService.hasHammerspoon();
        if (hasHammerspoon) {
          try {
            await this.performHammerspoonClick(bundleId, x, y, clickType);
            console.log(`✅ [Click] Click performed using Hammerspoon`);
            return 'hammerspoon';
          } catch (hError: any) {
            console.warn(`⚠️  [Click] Hammerspoon click failed, falling back:`, hError?.message || hError);
          }
        }

        // Try cliclick next for robust multi-monitor support
        const hasCliclick = await this.desktopService.hasCliclick();

        if (hasCliclick) {
          await this.performCliclickClick(bundleId, x, y, clickType);
          console.log(`✅ [Click] Click performed using cliclick`);
          return 'cliclick';
        }

        await this.performAppleScriptClick(bundleId, x, y, clickType);
        console.log(`✅ [Click] Click performed using AppleScript`);
        console.log(
          `ℹ️  [Click] For better multi-monitor support, install cliclick: brew install cliclick`
        );
        return 'applescript';
      });

      const screenshot = await this.captureApplicationScreenshot(bundleId, context, {
        appName,
      });

      const result = this.formatSuccessResult(
        `Click performed in ${appName} at (${x}, ${y})\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${bundleId}\n` +
          `**Type:** ${clickType}\n` +
          `**Method:** ${method}\n` +
          `**Coordinates:** (${x}, ${y})\n\n` +
          `✨ **Focus preserved** - User's current window restored after click` +
          (screenshot?.sessionAssetUri
            ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``
            : ''),
        {
          bundleId,
          appBundleId: bundleId,
          appName,
          x,
          y,
          clickType,
          method,
          hasHammerspoon: method === 'hammerspoon',
          hasCliclick: method === 'cliclick',
          timestamp: new Date().toISOString(),
          desktopAppleBundleId: bundleId,
          latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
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
  private async performCliclickClick(bundleId: string, x: number, y: number, clickType: ClickType): Promise<void> {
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
  private async performAppleScriptClick(bundleId: string, x: number, y: number, clickType: ClickType): Promise<void> {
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
