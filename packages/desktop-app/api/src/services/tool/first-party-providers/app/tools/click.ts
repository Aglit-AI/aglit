import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import type { ClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import { createClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import { AppService } from '../../../../core/app-service';
import { DesktopService } from '../../../../core/desktop-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ClickActionType, DisplayInfo } from '../../desktop/types';

const CLICK_TYPE_VALUES: ClickActionType[] = ['left', 'right', 'double', 'touchpad_expand'];

/**
 * Click tool - clicks at specific coordinates within a macOS application window
 */
export class DesktopClickTool extends BaseDesktopTool {
  private appService: AppService;

  constructor(desktopService: DesktopService) {
    super(desktopService);
    this.appService = container.resolve(AppService);
  }

  get id(): string {
    return 'p1_desktop_click';
  }

  get name(): string {
    return 'p1_desktop_click';
  }

  get displayName(): string {
    return 'Click on Desktop Surface';
  }

  get description(): string {
    return 'Click at specific coordinates within a macOS application window without stealing focus. Provide the app bundleId to scope clicks to that window, or pass `"desktop"` as the bundleId to perform a raw desktop/screen click.';
  }

  get shortDescription(): string {
    return 'Click in app window';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'app';
  }

  get autoExecute(): boolean {
    return false; // Clicking can trigger actions - require approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the application to click in (e.g., "com.apple.reminders"). Set this to "desktop" to click directly on the macOS desktop or dialogs without targeting a specific app.',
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
          enum: CLICK_TYPE_VALUES,
          description:
            'Type of click to perform (default: left). Use "touchpad_expand" for the macOS smart zoom gesture.',
          default: 'left',
        },
        windowId: {
          type: 'number',
          description:
            'Window ID to scope the click (use App View to enumerate available windows).',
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
    const normalizedBundle = args.bundleId.trim().toLowerCase();
    const isDesktopTarget = normalizedBundle === 'desktop';

    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.x < 0 || args.y < 0) {
      throw new Error('x and y must be non-negative');
    }

    if (args.clickType && !CLICK_TYPE_VALUES.includes(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double, touchpad_expand');
    }

    const normalizedWindow = this.normalizeWindowId(args.windowId);
    if (!isDesktopTarget && normalizedWindow === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
    }

    if (args.coordinateSystem && !['screen', 'window'].includes(args.coordinateSystem)) {
      throw new Error('coordinateSystem must be either "screen" or "window"');
    }

    if (isDesktopTarget && args.coordinateSystem === 'window') {
      throw new Error('Desktop clicks must use screen coordinates');
    }

    if (!isDesktopTarget && args.coordinateSystem === 'window' && args.windowId === undefined) {
      throw new Error('coordinateSystem "window" requires a windowId');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      if (!context?.agentId || !context?.sessionId) {
        return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
          bundleId: args.bundleId,
          x: args.x,
          y: args.y,
        });
      }

      const bundleId: string = args.bundleId;
      const normalizedBundleId = bundleId.trim().toLowerCase();
      const isDesktopTarget = normalizedBundleId === 'desktop';
      const originalWindowId = args.windowId;
      if (isDesktopTarget) {
        return this.executeDesktopSurfaceClick({
          x: args.x,
          y: args.y,
          clickType,
          context,
          agentId: context.agentId,
          sessionId: context.sessionId,
        });
      }
      const windowId = this.normalizeWindowId(originalWindowId)!;
      let coordinateSystem: 'screen' | 'window' =
        (args.coordinateSystem as 'screen' | 'window' | undefined) ??
        (windowId !== undefined ? 'window' : 'screen');
      const inputX = args.x;
      const inputY = args.y;
      const clickType: ClickActionType = (args.clickType as ClickActionType) || 'left';
      let coordinateReinterpreted = false;

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(bundleId);

      const initiatedByUser = args?.initiatedBy === 'user';
      const interactionSource = initiatedByUser ? 'user' : 'automation';

      let targetWindow =
        windowId !== undefined ? await this.desktopService.getWindowById(windowId, bundleId) : null;

      if (!targetWindow) {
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
      let windowCoordinates: { x: number; y: number } | undefined;

      if (targetWindow && coordinateSystem === 'window') {
        windowBounds = targetWindow.bounds;
        const withinBounds =
          inputX >= 0 && inputY >= 0 && inputX < windowBounds.width && inputY < windowBounds.height;

        if (withinBounds) {
          screenX = windowBounds.x + inputX;
          screenY = windowBounds.y + inputY;
          windowCoordinates = { x: inputX, y: inputY };
        } else {
          const looksLikeScreenCoordinates =
            inputX >= windowBounds.x &&
            inputX < windowBounds.x + windowBounds.width &&
            inputY >= windowBounds.y &&
            inputY < windowBounds.y + windowBounds.height;

          if (looksLikeScreenCoordinates) {
            coordinateSystem = 'screen';
            coordinateReinterpreted = true;
            screenX = inputX;
            screenY = inputY;
            windowCoordinates = {
              x: inputX - windowBounds.x,
              y: inputY - windowBounds.y,
            };
          } else {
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
        }
      } else if (targetWindow && windowBounds) {
        const relativeX = screenX - windowBounds.x;
        const relativeY = screenY - windowBounds.y;
        if (
          relativeX >= 0 &&
          relativeY >= 0 &&
          relativeX < windowBounds.width &&
          relativeY < windowBounds.height
        ) {
          windowCoordinates = { x: relativeX, y: relativeY };
        }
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

      const buildCoordinateSummary = () => {
        if (windowBounds && windowCoordinates) {
          if (coordinateSystem === 'window') {
            return `window (${windowCoordinates.x}, ${windowCoordinates.y}) → screen (${screenX}, ${screenY})`;
          }
          return `screen (${screenX}, ${screenY}) [window offset ${windowCoordinates.x}, ${windowCoordinates.y}]`;
        }
        if (coordinateSystem === 'window' && windowBounds) {
          return `window (${inputX}, ${inputY}) → screen (${screenX}, ${screenY})`;
        }
        return `screen (${screenX}, ${screenY})`;
      };
      let coordinateSummary = buildCoordinateSummary();

      console.log(
        `🖱️  [DesktopClick] ${appName}${
          originalWindowId ? ` window ${originalWindowId}` : windowId ? ` window ${windowId}` : ''
        } at ${coordinateSummary} - type: ${clickType}`
      );

      let method: string | undefined;
      let inputMode: 'background' | 'global_event' = 'global_event';
      const backgroundPid =
        typeof targetWindow?.ownerProcessId === 'number' ? targetWindow.ownerProcessId : null;
      const supportsBackgroundClick =
        process.platform === 'darwin' &&
        backgroundPid !== null &&
        clickType !== 'touchpad_expand';

      if (supportsBackgroundClick) {
        const result = await this.desktopService.clickInProcess(
          backgroundPid!,
          screenX,
          screenY,
          clickType === 'double' || clickType === 'right' || clickType === 'left'
            ? clickType
            : 'left'
        );
        if (result.success) {
          method = 'background_process';
          inputMode = 'background';
          console.log('✅ [DesktopClick] Background click performed via CGEventPostToPid');
        } else {
          console.warn(
            `⚠️  [DesktopClick] Background click failed (${result.error || 'unknown error'}). Falling back to global event.`
          );
        }
      }

      if (!method) {
        if (clickType === 'touchpad_expand') {
          await this.desktopService.touchpadExpand(screenX, screenY);
          method = 'touchpad_expand';
          console.log('✅ [DesktopClick] Touchpad expand gesture performed');
        } else {
          await this.desktopService.click(screenX, screenY, clickType);
          method = this.desktopService.getAutomationMethod();
          console.log(`✅ [DesktopClick] Click performed using ${method}`);
        }
      }

      // Capture app frame after click
      await this.captureAppFrameAfterAction(context, {
        bundleId,
        windowId,
        appName,
        windowName: targetWindow?.title,
      });

      windowBounds = targetWindow?.bounds ?? windowBounds;
      if (windowBounds && coordinateSystem === 'screen' && !windowCoordinates) {
        const relativeX = screenX - windowBounds.x;
        const relativeY = screenY - windowBounds.y;
        if (
          relativeX >= 0 &&
          relativeY >= 0 &&
          relativeX < windowBounds.width &&
          relativeY < windowBounds.height
        ) {
          windowCoordinates = { x: relativeX, y: relativeY };
        }
      }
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
          `**Input Mode:** ${inputMode === 'background' ? 'Background (no focus change)' : 'Global event'}\n` +
          `**Coordinate System:** ${coordinateSystem}${
            coordinateReinterpreted ? ' (interpreted from provided coordinates)' : ''
          }\n` +
          `**Coordinates:** ${coordinateSummary}\n` +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : '') +
          {
            bundleId,
            appBundleId: bundleId,
            appName,
            x: screenX,
            y: screenY,
            clickType,
            method,
            inputMode,
            coordinateSystem,
            coordinateSummary,
            screenCoordinates: { x: screenX, y: screenY },
            windowCoordinates,
            windowId: originalWindowId ?? windowId,
            windowTitle: targetWindow?.title,
            windowBounds,
            timestamp: new Date().toISOString(),
            desktopAppleBundleId: bundleId,
            coordinateReinterpreted,
          },
        {
          bundleId,
          appName,
          windowId,
          windowTitle: targetWindow?.title,
          coordinateSystem,
          screenCoordinates: { x: screenX, y: screenY },
          windowCoordinates,
          action: 'click',
          source: interactionSource,
          coordinateReinterpreted,
        }
      );

      const annotation = await this.buildClickAnnotation({
        windowBounds,
        windowCoordinates,
        screenCoordinates: { x: screenX, y: screenY },
        coordinateSummary,
        appName,
      });

      // Build toolReason for app click
      const toolReason = `Click at (${screenX}, ${screenY}) in ${appName || bundleId}`;

      const finalResult = (
        annotation
          ? {
              ...result,
              _meta: {
                ...(result._meta ?? {}),
                toolReason,
                annotation,
              },
            }
          : {
              ...result,
              _meta: {
                ...(result._meta ?? {}),
                toolReason,
              },
            }
      ) as CallToolResult;

      // Annotate both app and desktop live streams with the click action
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const appStreamId = await this.appService.ensureAppStreamStarted({
            agentId: context.agentId,
            sessionId: context.sessionId,
            bundleId,
            windowId,
            appName: appName || undefined,
          });

          await this.appService.annotateAppStream({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId: appStreamId,
            toolResult: finalResult,
          });

          // Also annotate the desktop stream (for desktop full screen view)
          try {
            const targetDisplay = await this.appService.findDisplayForCoordinate(screenX, screenY);

            if (targetDisplay) {
              const desktopStreamId = await this.appService.ensureDesktopStreamStarted({
                agentId: context.agentId,
                sessionId: context.sessionId,
                displayId: targetDisplay.id,
                displayName: `Display ${targetDisplay.id}`,
              });

              await this.appService.annotateDesktopStream({
                agentId: context.agentId,
                sessionId: context.sessionId,
                streamId: desktopStreamId,
                toolResult: finalResult,
              });
            }
          } catch (error) {
            console.warn('⚠️  [DesktopClick] Failed to annotate desktop stream:', error);
          }
        } catch (error) {
          console.warn('⚠️  [DesktopClick] Failed to annotate live stream:', error);
        }
      }

      return finalResult;
    } catch (error: any) {
      console.error(`❌ [DesktopClick] Error:`, error);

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

  private async buildClickAnnotation(options: {
    windowBounds?: { width: number; height: number } | null;
    windowCoordinates?: { x: number; y: number } | null;
    screenCoordinates: { x: number; y: number };
    coordinateSummary: string;
    appName: string;
  }): Promise<ClickAnnotationMetadata | null> {
    const { windowBounds, windowCoordinates, screenCoordinates, coordinateSummary, appName } =
      options;

    if (
      windowBounds &&
      windowBounds.width > 0 &&
      windowBounds.height > 0 &&
      windowCoordinates &&
      Number.isFinite(windowCoordinates.x) &&
      Number.isFinite(windowCoordinates.y)
    ) {
      return (
        createClickAnnotationMetadata({
          frameWidth: windowBounds.width,
          frameHeight: windowBounds.height,
          pointX: windowCoordinates.x,
          pointY: windowCoordinates.y,
          label: `${appName} click`,
          text: coordinateSummary,
        }) ?? null
      );
    }

    try {
      const displays = await this.desktopService.getDisplays();
      if (!displays || displays.length === 0) {
        return null;
      }

      const targetDisplay = this.findDisplayForPoint(
        displays,
        screenCoordinates.x,
        screenCoordinates.y
      );
      if (!targetDisplay) {
        return null;
      }

      const relativeX = screenCoordinates.x - targetDisplay.bounds.x;
      const relativeY = screenCoordinates.y - targetDisplay.bounds.y;
      if (relativeX < 0 || relativeY < 0) {
        return null;
      }

      return (
        createClickAnnotationMetadata({
          frameWidth: targetDisplay.bounds.width,
          frameHeight: targetDisplay.bounds.height,
          pointX: relativeX,
          pointY: relativeY,
          label: `${appName} click`,
          text: coordinateSummary,
        }) ?? null
      );
    } catch (error) {
      console.warn('⚠️  [DesktopClick] Unable to compute display annotation coordinates:', error);
      return null;
    }
  }

  private async executeDesktopSurfaceClick(params: {
    x: number;
    y: number;
    clickType: ClickActionType;
    context?: ToolExecutionContext;
    agentId: string;
    sessionId: string;
  }): Promise<CallToolResult> {
    const { x, y, clickType, context, agentId, sessionId } = params;

    const validation = await this.desktopService.validateCoordinates(x, y);
    if (!validation.valid) {
      return this.formatErrorResult(
        validation.reason || ERROR_MESSAGES.INVALID_COORDINATES,
        validation
      );
    }

    let method: string | undefined;
    if (clickType === 'touchpad_expand') {
      await this.desktopService.touchpadExpand(x, y);
      method = 'touchpad_expand';
    } else {
      await this.desktopService.click(x, y, clickType);
      method = this.desktopService.getAutomationMethod();
    }

    const summary = `Click performed on desktop at screen (${x}, ${y})\n\n` +
      `**Type:** ${clickType}\n` +
      `**Method:** ${method}\n`;

    const metadata = {
      action: 'click',
      bundleId: 'desktop',
      desktopAppleBundleId: 'desktop',
      screenCoordinates: { x, y },
      clickType,
      visualTarget: 'desktop',
      method,
    };

    const result = this.formatSuccessResult(summary, metadata, metadata);

    if (agentId && sessionId) {
      try {
        const display = await this.appService.findDisplayForCoordinate(x, y);
        if (display) {
          const streamId = await this.appService.ensureDesktopStreamStarted({
            agentId,
            sessionId,
            displayId: display.id,
            displayName: `Display ${display.id}`,
          });
          await this.appService.annotateDesktopStream({
            agentId,
            sessionId,
            streamId,
            toolResult: {
              ...result,
              _meta: {
                ...(result._meta ?? {}),
                toolReason: `Desktop click at (${x}, ${y})`,
              },
            },
          });
        }
      } catch (error) {
        console.warn('⚠️  [DesktopClick] Failed to annotate desktop stream:', error);
      }
    }

    return {
      ...result,
      _meta: {
        ...(result._meta ?? {}),
        toolReason: `Desktop click at (${x}, ${y})`,
      },
    };
  }

  private findDisplayForPoint(displays: DisplayInfo[], x: number, y: number): DisplayInfo | null {
    for (const display of displays) {
      const bounds = display.bounds;
      if (
        x >= bounds.x &&
        x < bounds.x + bounds.width &&
        y >= bounds.y &&
        y < bounds.y + bounds.height
      ) {
        return display;
      }
    }
    return displays.find(display => display.primary) ?? displays[0] ?? null;
  }
}
