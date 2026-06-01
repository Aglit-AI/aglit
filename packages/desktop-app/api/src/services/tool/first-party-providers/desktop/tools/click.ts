import { CallToolResult } from '@aglit-ai/types';
import type { ClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import { createClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ClickActionType, DisplayInfo } from '../../desktop/types';
import {
  isBackgroundInputAllowed,
  shouldAvoidForegroundFallback,
} from '../utils/background-input-whitelist';
import {
  dispatchDirectMacClick,
  dispatchDirectMacDrag,
  isUncertainDirectMacInputError,
} from '../utils/direct-macos-input';

const CLICK_TYPE_VALUES: ClickActionType[] = ['left', 'right', 'double', 'touchpad_expand'];

const parseScreenshotDim = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
};

/**
 * Click tool - clicks at specific coordinates within a macOS application window
 */
export class DesktopClickTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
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
    return 'Click using explicit coordinates. For app windows, X/Y are window-relative by default. If the coordinates were read from a screenshot instead of the live window, also pass screenshotWidth and screenshotHeight so the tool can scale them deterministically. windowId is optional - if omitted, clicks the frontmost window. Use `"desktop"` as the appId to perform raw desktop/screen clicks.';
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

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
    }
    const normalizedBundle = args.appId.trim().toLowerCase();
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

    if (args.holdMs !== undefined) {
      if (typeof args.holdMs !== 'number' || !Number.isFinite(args.holdMs)) {
        throw new Error('holdMs must be a finite number');
      }
      if (args.holdMs < 0 || args.holdMs > 10000) {
        throw new Error('holdMs must be between 0 and 10000 milliseconds');
      }
      if (args.clickType === 'touchpad_expand' && args.holdMs > 0) {
        throw new Error('holdMs is not supported with touchpad_expand');
      }
    }

    // windowId is optional - if not provided, we'll use the frontmost window
    const normalizedWindow = this.normalizeWindowId(args.windowId);
    if (args.windowId !== undefined && normalizedWindow === undefined) {
      throw new Error('windowId must be a valid window identifier when provided');
    }

    if (args.coordinateSystem && !['screen', 'window', 'display'].includes(args.coordinateSystem)) {
      throw new Error('coordinateSystem must be one of: "screen", "window", or "display"');
    }

    if (isDesktopTarget && args.coordinateSystem === 'window') {
      throw new Error('Desktop clicks must use screen coordinates');
    }

    // Validate drag parameters - both must be provided together
    const hasDragToX = args.dragToX !== undefined;
    const hasDragToY = args.dragToY !== undefined;
    if (hasDragToX !== hasDragToY) {
      throw new Error('dragToX and dragToY must both be provided together');
    }
    if (hasDragToX && hasDragToY) {
      if (typeof args.dragToX !== 'number' || typeof args.dragToY !== 'number') {
        throw new Error('dragToX and dragToY must be numbers');
      }
      if (args.dragToX < 0 || args.dragToY < 0) {
        throw new Error('dragToX and dragToY must be non-negative');
      }
      // Cannot combine drag with special click types
      if (args.clickType && args.clickType !== 'left') {
        throw new Error(
          'Drag operations only support left click (default). Remove clickType or set to "left"'
        );
      }
      if (args.holdMs !== undefined) {
        throw new Error('holdMs cannot be combined with dragToX/dragToY');
      }
    }

    // Validate release parameter (only relevant when drag coordinates provided)
    if (args.release !== undefined && typeof args.release !== 'boolean') {
      throw new Error('release must be a boolean');
    }

    const hasScreenshotW = parseScreenshotDim(args?.screenshotWidth) !== null;
    const hasScreenshotH = parseScreenshotDim(args?.screenshotHeight) !== null;
    if (hasScreenshotW !== hasScreenshotH) {
      throw new Error('screenshotWidth and screenshotHeight must both be provided together');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Validate arguments
      this.validateArgs(args);

      // Auto-generate session context if not provided
      const normalizedContext = this.normalizeContext(context);

      const appId: string = args.appId;
      const normalizedBundleId = appId.trim().toLowerCase();
      const isDesktopTarget = normalizedBundleId === 'desktop';
      const clickType: ClickActionType = (args.clickType as ClickActionType) || 'left';
      const originalWindowId = args.windowId;
      const requestedCoordinateSystem =
        typeof args.coordinateSystem === 'string'
          ? (args.coordinateSystem as string).toLowerCase()
          : undefined;
      const holdMs = args.holdMs !== undefined ? Math.round(args.holdMs) : 0;
      const desktopDisplayId = this.resolveDisplayId(
        args?.display ?? args?.displayId ?? args?.screenId
      );

      if (isDesktopTarget) {
        return this.executeDesktopSurfaceClick({
          x: args.x,
          y: args.y,
          clickType,
          holdMs,
          displayId: desktopDisplayId,
          coordinateSystem: requestedCoordinateSystem === 'display' ? 'display' : 'screen',
          initiatedBy: args?.initiatedBy,
          context,
          agentId: normalizedContext.agentId,
          sessionId: normalizedContext.sessionId,
        });
      }

      let normalizedWindowId = this.normalizeWindowId(originalWindowId);

      // If windowId not provided, get the frontmost window for this app
      if (normalizedWindowId === undefined) {
        const windows = await this.desktopService.getWindows(appId);
        if (!windows || windows.length === 0) {
          return this.formatErrorResult(`No windows found for ${appId}. Is the app open?`, {
            appId,
            x: args.x,
            y: args.y,
          });
        }
        // Use frontmost window (first in list) or first available
        const frontmost = windows.find(w => w.isFrontmost) ?? windows[0];
        normalizedWindowId = frontmost.id;
        console.log(
          `[DesktopClick] No windowId provided, using frontmost window ${normalizedWindowId} for ${appId}`
        );
      }

      const inputX = args.x;
      const inputY = args.y;
      const treatInputAsScreen = requestedCoordinateSystem === 'screen';

      // Get app name for logging
      const appName = await this.getAppNameFromBundleId(appId);

      const initiatedByUser =
        args?.initiatedBy === 'user' || args?.source === 'user' || args?.__userInitiated === true;
      const interactionSource = initiatedByUser ? 'user' : 'automation';

      const targetWindow = await this.desktopService.getWindowById(normalizedWindowId, appId);
      const windowId = normalizedWindowId;

      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          appId,
          appName,
          windowId: originalWindowId ?? windowId,
          x: inputX,
          y: inputY,
        });
      }

      let screenX = inputX;
      let screenY = inputY;
      let windowBounds = targetWindow?.bounds ?? null;
      if (!windowBounds) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          appId,
          appName,
          windowId,
          x: inputX,
          y: inputY,
        });
      }

      let windowCoordinates: { x: number; y: number } = treatInputAsScreen
        ? { x: inputX - windowBounds.x, y: inputY - windowBounds.y }
        : { x: inputX, y: inputY };

      let scaleX: number | null = null;
      let scaleY: number | null = null;
      let scaleSourceLabel: string | null = null;

      if (!treatInputAsScreen) {
        let sourceDimensions: { width: number; height: number } | null = null;
        const explicitW = parseScreenshotDim(args?.screenshotWidth);
        const explicitH = parseScreenshotDim(args?.screenshotHeight);
        if (explicitW !== null && explicitH !== null) {
          sourceDimensions = { width: explicitW, height: explicitH };
          scaleSourceLabel = 'explicitScreenshotSize';
        }

        if (
          sourceDimensions &&
          sourceDimensions.width > 0 &&
          sourceDimensions.height > 0 &&
          windowBounds.width > 0 &&
          windowBounds.height > 0
        ) {
          scaleX = windowBounds.width / sourceDimensions.width;
          scaleY = windowBounds.height / sourceDimensions.height;
          console.log(
            `[DesktopClick] Scaling coordinates using ${scaleSourceLabel} ${sourceDimensions.width}x${sourceDimensions.height} -> window ${windowBounds.width}x${windowBounds.height} (scaleX=${scaleX.toFixed(3)}, scaleY=${scaleY.toFixed(3)})`
          );
          windowCoordinates = {
            x: Math.round(windowCoordinates.x * scaleX),
            y: Math.round(windowCoordinates.y * scaleY),
          };
        } else if (sourceDimensions) {
          console.log(
            `[DesktopClick] Unable to scale coordinates — missing source image dimensions for ${appId}`
          );
        }
      }

      const withinBounds =
        windowCoordinates.x >= 0 &&
        windowCoordinates.y >= 0 &&
        windowCoordinates.x < windowBounds.width &&
        windowCoordinates.y < windowBounds.height;

      const hasValidBounds =
        windowBounds.width > 0 && windowBounds.height > 0 && Number.isFinite(windowBounds.width);
      if (hasValidBounds && !withinBounds) {
        return this.formatErrorResult(
          `Coordinates must fall within the captured window bounds (width ${windowBounds.width}, height ${windowBounds.height}).`,
          {
            appId,
            appName,
            windowId,
            x: inputX,
            y: inputY,
            bounds: windowBounds,
          }
        );
      }

      screenX = windowBounds.x + windowCoordinates.x;
      screenY = windowBounds.y + windowCoordinates.y;
      const coordinateSystem: 'window' | 'screen' = 'window';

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
          appId,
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
          return `window (${windowCoordinates.x}, ${windowCoordinates.y}) → screen (${screenX}, ${screenY})`;
        }
        return `screen (${screenX}, ${screenY})`;
      };
      let coordinateSummary = buildCoordinateSummary();
      console.log(
        `[DesktopClick] Final resolved coordinates for ${appName}: ${coordinateSummary} (coordinateSystem=${coordinateSystem}, treatInputAsScreen=${treatInputAsScreen})`
      );

      console.log(
        `🖱️  [DesktopClick] ${appName}${
          originalWindowId ? ` window ${originalWindowId}` : windowId ? ` window ${windowId}` : ''
        } at ${coordinateSummary} - type: ${clickType}`
      );

      let method: string | undefined;
      let inputMode: 'background' | 'foreground' | 'direct' = 'foreground';
      let focusAttempted = false;
      let focusSucceeded = false;
      const targetPid =
        !isDesktopTarget &&
        typeof targetWindow?.ownerProcessId === 'number' &&
        targetWindow.ownerProcessId > 0
          ? targetWindow.ownerProcessId
          : !isDesktopTarget
            ? await this.desktopService.getPidByBundleId(appId)
            : null;

      // Check if this is a drag operation
      const isDragOperation = args.dragToX !== undefined && args.dragToY !== undefined;
      let dragEndScreenX: number | undefined;
      let dragEndScreenY: number | undefined;
      let dragEndWindowCoordinates: { x: number; y: number } | undefined;

      // Calculate drag end coordinates if this is a drag operation
      if (isDragOperation) {
        // Apply same coordinate transformations to drag end point
        let dragWindowCoords = treatInputAsScreen
          ? { x: args.dragToX - windowBounds.x, y: args.dragToY - windowBounds.y }
          : { x: args.dragToX, y: args.dragToY };

        // Apply scaling if we have screenshot metadata
        if (scaleX !== null && scaleY !== null) {
          dragWindowCoords = {
            x: Math.round(dragWindowCoords.x * scaleX),
            y: Math.round(dragWindowCoords.y * scaleY),
          };
        }

        // Validate drag end coordinates are within window bounds
        const dragWithinBounds =
          dragWindowCoords.x >= 0 &&
          dragWindowCoords.y >= 0 &&
          dragWindowCoords.x < windowBounds.width &&
          dragWindowCoords.y < windowBounds.height;

        if (hasValidBounds && !dragWithinBounds) {
          return this.formatErrorResult(
            `Drag end coordinates must fall within the captured window bounds (width ${windowBounds.width}, height ${windowBounds.height}).`,
            {
              appId,
              appName,
              windowId,
              dragToX: args.dragToX,
              dragToY: args.dragToY,
              bounds: windowBounds,
            }
          );
        }

        const computedDragEndX = windowBounds.x + dragWindowCoords.x;
        const computedDragEndY = windowBounds.y + dragWindowCoords.y;
        dragEndScreenX = computedDragEndX;
        dragEndScreenY = computedDragEndY;
        dragEndWindowCoordinates = dragWindowCoords;

        // Validate drag end coordinates are within screen bounds
        const dragValidation = await this.desktopService.validateCoordinates(
          computedDragEndX,
          computedDragEndY
        );
        if (!dragValidation.valid) {
          return this.formatErrorResult(
            dragValidation.reason || 'Drag end coordinates are outside screen bounds',
            { dragToX: dragEndScreenX, dragToY: dragEndScreenY, validation: dragValidation }
          );
        }
      }

      const clickAction = async () => {
        if (clickType !== 'touchpad_expand') {
          if (isDragOperation && dragEndScreenX !== undefined && dragEndScreenY !== undefined) {
            try {
              const dispatched = await dispatchDirectMacDrag(
                screenX,
                screenY,
                dragEndScreenX,
                dragEndScreenY,
                targetPid
              );
              if (dispatched) {
                method = 'direct_macos_helper';
                inputMode = 'direct';
                console.log('✅ [DesktopClick] Drag performed through direct macOS helper');
                return;
              }
            } catch (directError) {
              if (isUncertainDirectMacInputError(directError)) {
                throw new Error(
                  `Direct macOS drag result is uncertain; refusing fallback to avoid duplicating the drag: ${
                    directError instanceof Error ? directError.message : String(directError)
                  }`
                );
              }
              console.warn(
                '⚠️  [DesktopClick] Direct macOS drag failed; falling back to standard automation:',
                directError instanceof Error ? directError.message : directError
              );
            }
          } else if (!isDragOperation && holdMs <= 0) {
            try {
              const dispatched = await dispatchDirectMacClick(
                screenX,
                screenY,
                clickType,
                targetPid
              );
              if (dispatched) {
                method = 'direct_macos_helper';
                inputMode = 'direct';
                console.log('✅ [DesktopClick] Click performed through direct macOS helper');
                return;
              }
            } catch (directError) {
              if (isUncertainDirectMacInputError(directError)) {
                throw new Error(
                  `Direct macOS click result is uncertain; refusing fallback to avoid duplicating the click: ${
                    directError instanceof Error ? directError.message : String(directError)
                  }`
                );
              }
              console.warn(
                '⚠️  [DesktopClick] Direct macOS click failed; falling back to standard automation:',
                directError instanceof Error ? directError.message : directError
              );
            }
          }
        }

        if (!isDesktopTarget) {
          const backgroundClickType =
            clickType === 'left' || clickType === 'right' || clickType === 'double'
              ? clickType
              : null;
          const allowBackground =
            !isDragOperation &&
            holdMs <= 0 &&
            targetPid !== null &&
            backgroundClickType !== null &&
            isBackgroundInputAllowed({ appId, appName, action: 'click' });
          const avoidForegroundFallback =
            !initiatedByUser && shouldAvoidForegroundFallback({ appId, appName, action: 'click' });

          if (allowBackground && targetPid && backgroundClickType) {
            const backgroundResult = await this.desktopService.clickInProcess(
              targetPid,
              screenX,
              screenY,
              backgroundClickType
            );
            if (backgroundResult.success) {
              method = 'background_process';
              inputMode = 'background';
              console.log(
                `✅ [DesktopClick] Background click delivered to ${appName} (pid ${targetPid})`
              );
              return;
            }
            console.warn(
              `⚠️  [DesktopClick] Background click failed (${backgroundResult.error || 'unknown error'}). Falling back to focus + global click.`
            );
            if (avoidForegroundFallback) {
              throw new Error(
                `Background click failed for ${appName} (${backgroundResult.error || 'unknown error'}). Foreground fallback is disabled for this app to preserve focus.`
              );
            }
          } else if (avoidForegroundFallback) {
            throw new Error(
              `Background click is required for ${appName}, but the current click request cannot be delivered without foreground focus.`
            );
          }

          if (!initiatedByUser) {
            focusAttempted = true;
            try {
              focusSucceeded = await this.desktopService.focusWindow(
                appId,
                windowId,
                targetWindow?.ownerName || appName
              );
              if (focusSucceeded) {
                console.log(
                  `✅ [DesktopClick] Focused ${appName} (window ${windowId}) before click`
                );
              } else {
                console.warn(
                  `⚠️  [DesktopClick] Unable to focus ${appName} (window ${windowId}) before click`
                );
              }
            } catch (focusError) {
              console.warn(
                `⚠️  [DesktopClick] Focus attempt failed for ${appName}:`,
                focusError instanceof Error ? focusError.message : focusError
              );
            }
          }
        }

        if (clickType === 'touchpad_expand') {
          await this.desktopService.touchpadExpand(screenX, screenY);
          method = 'touchpad_expand';
          inputMode = 'foreground';
          console.log('✅ [DesktopClick] Touchpad expand gesture performed');
          return;
        }

        // Perform drag operation if drag coordinates are provided
        if (isDragOperation && dragEndScreenX !== undefined && dragEndScreenY !== undefined) {
          console.log(
            `🖱️  [DesktopClick] Performing drag from (${screenX}, ${screenY}) to (${dragEndScreenX}, ${dragEndScreenY})`
          );
          await this.desktopService.drag(screenX, screenY, dragEndScreenX, dragEndScreenY);
          method = this.desktopService.getAutomationMethod();
          inputMode = 'foreground';
          console.log(`✅ [DesktopClick] Drag performed using ${method}`);
          return;
        }

        await this.desktopService.click(screenX, screenY, clickType, holdMs);
        method = this.desktopService.getAutomationMethod();
        inputMode = 'foreground';
        console.log(`✅ [DesktopClick] Click performed using ${method}`);
      };

      if (isDesktopTarget) {
        await clickAction();
      } else if (initiatedByUser) {
        await clickAction();
      } else if (process.platform === 'darwin') {
        await clickAction();
      } else {
        await this.executeWithFocusPreservation(clickAction);
      }

      // Capture app frame after click
      const postActionCapture = this.captureAppFrameAfterAction(context, {
        appId,
        windowId,
        appName,
        windowName: targetWindow?.title,
        captureMetadata: {
          source: interactionSource,
        },
      });
      if (initiatedByUser) {
        void postActionCapture;
      } else {
        await postActionCapture;
      }

      windowBounds = targetWindow?.bounds ?? windowBounds;
      coordinateSummary = buildCoordinateSummary();

      // Build drag coordinate summary if this was a drag operation
      const release = args.release !== false; // defaults to true
      const buildDragSummary = () => {
        if (!isDragOperation || !dragEndWindowCoordinates || !dragEndScreenX || !dragEndScreenY) {
          return '';
        }
        return `**Drag To:** window (${dragEndWindowCoordinates.x}, ${dragEndWindowCoordinates.y}) → screen (${dragEndScreenX}, ${dragEndScreenY})\n**Released:** ${release ? 'Yes' : 'No'}\n`;
      };

      const actionLabel = isDragOperation ? 'Drag' : 'Click';
      const actionType = isDragOperation
        ? 'drag'
        : clickType === 'double'
          ? 'double_click'
          : clickType === 'right'
            ? 'right_click'
            : 'click';
      const actionMetadata = {
        appId,
        windowId: String(originalWindowId ?? windowId),
        action: actionType,
        x: screenX,
        y: screenY,
        windowCoordinates,
        windowBounds,
        source: interactionSource,
        screenCoordinates: { x: screenX, y: screenY },
      };

      const renderedInputMode = inputMode as string;
      const result = this.formatSuccessResult(
        `${actionLabel} performed in ${appName}${
          originalWindowId
            ? ` (window ${originalWindowId})`
            : windowId
              ? ` (window ${windowId})`
              : ''
        }\n\n` +
          `**App:** ${appName}\n` +
          `**Bundle ID:** ${appId}\n` +
          (windowId ? `**Window ID:** ${windowId}\n` : '') +
          `**Type:** ${isDragOperation ? 'drag' : clickType}\n` +
          (!isDragOperation && holdMs > 0 ? `**Hold:** ${holdMs}ms\n` : '') +
          `**Method:** ${method}\n` +
          `**Input Mode:** ${
            renderedInputMode === 'background'
              ? 'Background (no focus change)'
              : renderedInputMode === 'direct'
                ? 'Direct macOS helper (no explicit focus)'
                : 'Foreground'
          }\n` +
          `**Focus:** ${
            !focusAttempted
              ? 'Not requested'
              : focusSucceeded
                ? 'Brought window to foreground before clicking'
                : 'Failed to focus window before clicking'
          }\n` +
          `**Coordinate System:** ${coordinateSystem}\n` +
          `**Coordinates:** ${coordinateSummary}\n` +
          buildDragSummary() +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : ''),
        {
          appId,
          appName,
          x: screenX,
          y: screenY,
          clickType: isDragOperation ? 'drag' : clickType,
          holdMs: !isDragOperation ? holdMs : undefined,
          method,
          focusAttempted,
          focusSucceeded,
          inputMode,
          source: interactionSource,
          coordinateSystem,
          coordinateSummary,
          screenCoordinates: { x: screenX, y: screenY },
          windowCoordinates,
          windowId: originalWindowId ?? windowId,
          windowTitle: targetWindow?.title,
          windowBounds,
          ...(isDragOperation && {
            dragTo: {
              screenCoordinates: { x: dragEndScreenX, y: dragEndScreenY },
              windowCoordinates: dragEndWindowCoordinates,
            },
            released: release,
          }),
          timestamp: new Date().toISOString(),
        }
      );
      if (!result.metadata) {
        result.metadata = {};
      }
      Object.assign(result.metadata as Record<string, unknown>, actionMetadata);
      if (!result._meta) {
        result._meta = {};
      }
      Object.assign(result._meta as Record<string, unknown>, actionMetadata);

      const annotation = await this.buildClickAnnotation({
        windowBounds,
        windowCoordinates,
        screenCoordinates: { x: screenX, y: screenY },
        coordinateSummary,
        appName,
      });

      // Build toolReason for app click or drag
      const toolReason = isDragOperation
        ? `Drag from (${screenX}, ${screenY}) to (${dragEndScreenX}, ${dragEndScreenY}) in ${appName || appId}`
        : `Click at (${screenX}, ${screenY}) in ${appName || appId}${holdMs > 0 ? ` (hold ${holdMs}ms)` : ''}`;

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

      return finalResult;
    } catch (error: any) {
      console.error(`❌ [DesktopClick] Error:`, error);

      let errorMessage = error.message || ERROR_MESSAGES.CLICK_FAILED;

      // Provide more helpful error messages for common issues
      if (errorMessage.includes('timed out')) {
        errorMessage = `Click operation timed out. The app may be unresponsive.\n\n**Troubleshooting:**\n- Make sure ${args.appId || 'the app'} is running and responsive\n- Try taking a screenshot first to verify the app is available\n- Check if the app requires special permissions`;
      }

      return this.formatErrorResult(errorMessage, {
        appId: args.appId,
        x: args.x,
        y: args.y,
        clickType: args.clickType,
        holdMs: args.holdMs,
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
    holdMs?: number;
    displayId?: string | number;
    coordinateSystem?: 'screen' | 'display';
    initiatedBy?: string;
    context?: ToolExecutionContext;
    agentId: string;
    sessionId: string;
  }): Promise<CallToolResult> {
    const {
      x,
      y,
      clickType,
      holdMs = 0,
      displayId,
      coordinateSystem = 'screen',
      initiatedBy,
      context,
      agentId,
      sessionId,
    } = params;

    const resolvedDisplayId = await this.resolveDisplayIdForPoint(x, y, displayId);
    const streamId = `display-${resolvedDisplayId}`;

    let screenX = x;
    let screenY = y;
    if (coordinateSystem === 'display') {
      try {
        const displays = await this.desktopService.getDisplays();
        const targetDisplay =
          displays.find(display => String(display.id) === String(resolvedDisplayId)) ?? null;
        if (!targetDisplay) {
          return this.formatErrorResult(`Display ${resolvedDisplayId} was not found`, {
            x,
            y,
            displayId: resolvedDisplayId,
          });
        }
        screenX = Math.round(targetDisplay.bounds.x + x);
        screenY = Math.round(targetDisplay.bounds.y + y);
      } catch (error) {
        return this.formatErrorResult('Unable to resolve desktop display coordinates', {
          x,
          y,
          displayId: resolvedDisplayId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const validation = await this.desktopService.validateCoordinates(screenX, screenY);
    if (!validation.valid) {
      return this.formatErrorResult(
        validation.reason || ERROR_MESSAGES.INVALID_COORDINATES,
        validation
      );
    }

    let method: string | undefined;
    let inputMode: 'direct' | 'global_event' = 'global_event';
    if (clickType === 'touchpad_expand') {
      await this.desktopService.touchpadExpand(screenX, screenY);
      method = 'touchpad_expand';
    } else {
      try {
        const dispatched =
          holdMs <= 0 ? await dispatchDirectMacClick(screenX, screenY, clickType) : false;
        if (dispatched) {
          method = 'direct_macos_helper';
          inputMode = 'direct';
        } else {
          await this.desktopService.click(screenX, screenY, clickType, holdMs);
          method = this.desktopService.getAutomationMethod();
        }
      } catch (directError) {
        if (isUncertainDirectMacInputError(directError)) {
          throw new Error(
            `Direct macOS desktop click result is uncertain; refusing fallback to avoid duplicating the click: ${
              directError instanceof Error ? directError.message : String(directError)
            }`
          );
        }
        console.warn(
          '⚠️  [DesktopClick] Direct macOS desktop click failed; falling back to standard automation:',
          directError instanceof Error ? directError.message : directError
        );
        await this.desktopService.click(screenX, screenY, clickType, holdMs);
        method = this.desktopService.getAutomationMethod();
      }
    }

    const source = initiatedBy === 'user' ? 'user' : 'automation';

    if (context?.agentId && context?.sessionId) {
      try {
        const postClickCapture = this.desktopService.captureDesktopFrame({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          displayId: resolvedDisplayId,
          label: `Desktop ${resolvedDisplayId}`,
          metadata: {
            source,
            action: 'click',
            appId: 'desktop',
            windowId: streamId,
            displayId: resolvedDisplayId,
            clickType,
            holdMs,
            inputMode,
          },
        });
        if (source === 'user') {
          void postClickCapture;
        } else {
          await postClickCapture;
        }
      } catch (error) {
        console.warn('⚠️  [DesktopClick] Failed to capture desktop frame:', error);
      }
    }

    const summary =
      `Click performed on desktop at screen (${x}, ${y})\n\n` +
      `**Type:** ${clickType}\n` +
      (holdMs > 0 ? `**Hold:** ${holdMs}ms\n` : '') +
      `**Method:** ${method}\n` +
      `**Input Mode:** ${
        inputMode === 'direct' ? 'Direct macOS helper (no explicit focus)' : 'Global event stream'
      }\n`;

    const metadata = {
      source,
      action: 'click',
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
      x: screenX,
      y: screenY,
      windowId: streamId,
      screenCoordinates: { x: screenX, y: screenY },
      inputCoordinates: { x, y, coordinateSystem },
      clickType,
      holdMs,
      displayId: resolvedDisplayId,
      display: resolvedDisplayId,
      screenId: resolvedDisplayId,
      visualTarget: 'desktop',
      method,
      inputMode,
    };

    const result = this.formatSuccessResult(summary, metadata);
    if (!result.metadata) {
      result.metadata = {};
    }
    Object.assign(result.metadata as Record<string, unknown>, metadata);
    if (!result._meta) {
      result._meta = {};
    }
    Object.assign(result._meta as Record<string, unknown>, metadata);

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

  private resolveDisplayId(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed.length) {
        return undefined;
      }
      const normalized = trimmed.replace(/^display[:\-]?/i, '');
      const parsed = Number.parseInt(normalized, 10);
      return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : undefined;
    }
    return undefined;
  }

  private async resolveDisplayIdForPoint(
    x: number,
    y: number,
    displayId?: string | number
  ): Promise<string> {
    const requestedDisplayId = this.resolveDisplayId(displayId);
    if (requestedDisplayId) {
      return requestedDisplayId;
    }

    try {
      const displays = await this.desktopService.getDisplays();
      const targetDisplay = this.findDisplayForPoint(displays, x, y);
      if (targetDisplay) {
        return targetDisplay.id;
      }
    } catch (error) {
      console.warn('⚠️  [DesktopClick] Failed to resolve display from point:', error);
    }

    return '1';
  }
}
