import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { DesktopService } from '../../../../core/desktop-service';
import { ClickType, ClickActionType, DesktopWindow, DisplayInfo } from '../../desktop/types';
import {
  buildClickResourceLink,
  ClickAnnotationInput,
  ClickPhase,
} from '../../../../../utils/click-annotation';

const CLICK_TYPE_VALUES: ClickActionType[] = ['left', 'right', 'double', 'touchpad_expand'];
import { LiveStreamActionService } from '../../../../live-stream/live-stream-action-service';

/**
 * Click tool - clicks at specific coordinates on the desktop
 */
export class AppClickTool extends BaseDesktopTool {
  private static readonly CAPTURE_TIMEOUT_MS = 4000;

  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_click';
  }

  get name(): string {
    return '1p_app_click';
  }

  get description(): string {
    return 'Click at specific coordinates within a macOS application window. Requires bundleId to scope clicks to a particular app. Optionally provide a windowId from `1p_app_view` so clicks can target dialogs or secondary windows. Works in background with minimal disruption to the user.';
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
          enum: CLICK_TYPE_VALUES,
          description:
            'Type of click to perform (default: left). Use "touchpad_expand" for the macOS smart zoom gesture.',
          default: 'left',
        },
        windowId: {
          type: 'number',
          description:
            'Optional window ID from `1p_app_view`. When provided, the click will be scoped to that window (useful for dialogs and popovers).',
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

    if (args.clickType && !CLICK_TYPE_VALUES.includes(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double, touchpad_expand');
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

      if (!context?.agentId || !context?.sessionId) {
        return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
          bundleId: args.bundleId,
          x: args.x,
          y: args.y,
        });
      }

      const bundleId: string = args.bundleId;
      const originalWindowId = args.windowId;
      const windowId = this.normalizeWindowId(originalWindowId);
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
        `🖱️  [AppClick] ${appName}${
          originalWindowId ? ` window ${originalWindowId}` : windowId ? ` window ${windowId}` : ''
        } at ${coordinateSummary} - type: ${clickType}`
      );

      type WindowCapture = Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>>;
      type DisplayCapture = Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>>;
      const captureWarnings: string[] = [];

      // Focus window and perform click WITHOUT focus preservation
      // (focus preservation was causing immediate screen switches that broke live stream capture)
      let windowFocused = false;
      if (targetWindow) {
        windowFocused = await this.desktopService.focusWindow(
          bundleId,
          targetWindow.id,
          targetWindow.ownerName || appName
        );

        if (!windowFocused) {
          console.warn(
            `⚠️  [AppClick] Unable to focus window ${targetWindow.id} for ${appName}. Proceeding with best-effort click.`
          );
        } else {
          const refreshed = await this.desktopService.getWindowById(targetWindow.id, bundleId);
          if (refreshed) {
            targetWindow = refreshed;
            windowBounds = refreshed.bounds;
            if (coordinateSystem === 'window') {
              screenX = windowBounds.x + inputX;
              screenY = windowBounds.y + inputY;
              windowCoordinates = { x: inputX, y: inputY };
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
            } else if (windowBounds) {
              const relativeX = screenX - windowBounds.x;
              const relativeY = screenY - windowBounds.y;
              if (
                relativeX >= 0 &&
                relativeY >= 0 &&
                relativeX < windowBounds.width &&
                relativeY < windowBounds.height
              ) {
                windowCoordinates = { x: relativeX, y: relativeY };
              } else {
                windowCoordinates = undefined;
              }
              coordinateSummary = buildCoordinateSummary();
            }
          }
        }
      }

      // Activate the app first (if we have a bundleId) - macOS only for now
      if (bundleId && process.platform === 'darwin') {
        try {
          const activateScript = `tell application id "${bundleId}" to activate`;
          await this.executeAppleScript(activateScript);
          await new Promise(resolve => setTimeout(resolve, 100));
        } catch (error: any) {
          console.warn(
            `⚠️  [AppClick] Failed to activate app ${bundleId}:`,
            error?.message || error
          );
        }
      }

      let method: string;
      if (clickType === 'touchpad_expand') {
        await this.desktopService.touchpadExpand(screenX, screenY);
        method = 'touchpad_expand';
        console.log('✅ [AppClick] Touchpad expand gesture performed');
      } else {
        await this.desktopService.click(screenX, screenY, clickType);
        method = this.desktopService.getAutomationMethod();
        console.log(`✅ [AppClick] Click performed using ${method}`);
      }

      const windowCapturePromise: Promise<WindowCapture | null> = targetWindow
        ? this.captureWindowWithGrace(
            targetWindow,
            context,
            {
              appName,
              bundleId,
              recordLatest: true,
            },
            captureWarnings,
            'after'
          )
        : Promise.resolve(null);

      const displayCapturePromise: Promise<DisplayCapture | null> = this.withTimeout(
        () => this.captureDisplayContainingPoint(context, screenX, screenY),
        AppClickTool.CAPTURE_TIMEOUT_MS,
        `Display capture timed out after ${AppClickTool.CAPTURE_TIMEOUT_MS}ms`
      ).catch(error => {
        if (this.isRecoverableCaptureError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          captureWarnings.push(message);
          console.warn(`⚠️  [AppClick] ${message}`);
          return null;
        }
        throw error;
      });

      let [screenshot, postDisplayCapture] = await Promise.all([
        windowCapturePromise,
        displayCapturePromise,
      ]);

      if (!screenshot) {
        screenshot = await this.captureApplicationScreenshotWithGrace(
          bundleId,
          context,
          appName,
          captureWarnings
        );
      }

      let screenshotSource: WindowCapture | DisplayCapture | null = screenshot;
      if (!screenshotSource) {
        screenshotSource = postDisplayCapture;
      }

      windowBounds = targetWindow?.bounds ?? windowBounds;
      const screenshotPath = screenshot?.screenshotPath;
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
          `**Coordinate System:** ${coordinateSystem}${
            coordinateReinterpreted ? ' (interpreted from provided coordinates)' : ''
          }\n` +
          `**Coordinates:** ${coordinateSummary}\n` +
          (windowFocused ? `**Window Focused:** Yes\n` : '') +
          (windowBounds
            ? `**Window Bounds:** x=${windowBounds.x}, y=${windowBounds.y}, width=${windowBounds.width}, height=${windowBounds.height}\n`
            : '') +
          (windowFocused ? `\n🔍 Target window was brought to front for clicking` : '') +
          (screenshotPath ? `\n\n📸 Screenshot saved at \`${screenshotPath}\`` : ''),
        {
          bundleId,
          appBundleId: bundleId,
          appName,
          x: screenX,
          y: screenY,
          clickType,
          method,
          coordinateSystem,
          coordinateSummary,
          screenCoordinates: { x: screenX, y: screenY },
          windowCoordinates,
          windowId: originalWindowId ?? windowId,
          windowTitle: targetWindow?.title,
          windowFocused,
          windowBounds,
          timestamp: new Date().toISOString(),
          desktopAppleBundleId: bundleId,
          screenshotPath,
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

      const screenshotEntries = this.buildScreenshotEntries({
        preWindowCapture: null,
        postWindowCapture: screenshot,
        preDisplayCapture: null,
        postDisplayCapture,
        bundleId,
        appName,
        coordinateSystem,
        screenCoordinates: { x: screenX, y: screenY },
        windowCoordinates,
        coordinateSummary,
        sessionId: context?.sessionId,
      });

      if (screenshotEntries.length === 0) {
        return result;
      }

      let mergedContent = Array.isArray(result.content)
        ? [...result.content, ...screenshotEntries]
        : screenshotEntries;

      const annotationMeta = screenshotEntries
        .map(entry => entry._meta)
        .filter((meta): meta is Record<string, unknown> => Boolean(meta));

      const mergedMeta = annotationMeta.length
        ? {
            ...(result._meta ?? {}),
            screenshotAnnotations: [
              ...((Array.isArray((result._meta as any)?.screenshotAnnotations)
                ? ((result._meta as any).screenshotAnnotations as any[])
                : []) ?? []),
              ...annotationMeta,
            ],
          }
        : result._meta;

      if (captureWarnings.length > 0) {
        const warningText =
          '⚠️  Some screenshots were unavailable:\n' +
          captureWarnings.map(message => `- ${message}`).join('\n');
        mergedContent = [
          ...mergedContent,
          {
            type: 'text',
            text: warningText,
          },
        ];
      }

      const finalResult = {
        ...result,
        content: mergedContent,
        _meta: {
          ...mergedMeta,
          ...(captureWarnings.length
            ? {
                captureWarnings,
              }
            : {}),
        },
      };

      // Annotate both app and desktop live streams with the click action
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          const { deriveDesktopStreamId } = await import(
            '../../../../provider-invocation/execution/utils/tool-event-utils'
          );
          const liveStreamActionService = container.resolve(LiveStreamActionService);

          // If no windowId provided, get the frontmost window for this app
          let finalWindowId = originalWindowId ?? windowId;
          if (finalWindowId === undefined) {
            try {
              const windows = await this.desktopService.getWindows(bundleId);
              const frontmost = windows.find(w => w.isFrontmost);
              if (frontmost) {
                finalWindowId = frontmost.id;
                console.log(`✅ [AppClick] Using frontmost window ${finalWindowId} for ${bundleId}`);
              }
            } catch (error) {
              console.warn('⚠️  [AppClick] Failed to get frontmost window:', error);
            }
          }

          // Annotate the app stream - but only if we have a windowId
          // Without a windowId, deriveDesktopStreamId creates a generic stream with no frames
          if (finalWindowId !== undefined) {
            const appStreamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: finalWindowId,
              metadata: finalResult._meta,
            });
            await liveStreamActionService.annotateLiveStreamWithAction(
              context.agentId,
              context.sessionId,
              appStreamId,
              finalResult
            );
          } else {
            console.warn(
              `⚠️  [AppClick] Skipping app stream annotation - no windowId available for ${bundleId}`
            );
          }

          // Also annotate the desktop stream (for desktop full screen view)
          // Determine which display contains the click by checking screen coordinates
          try {
            const displays = await this.desktopService.getDisplays();
            let targetDisplay: DisplayInfo | null = null;

            // Find the display that contains the click coordinates
            for (const display of displays) {
              const bounds = display.bounds;
              if (
                screenX >= bounds.x &&
                screenX < bounds.x + bounds.width &&
                screenY >= bounds.y &&
                screenY < bounds.y + bounds.height
              ) {
                targetDisplay = display;
                break;
              }
            }

            if (targetDisplay) {
              const desktopStreamId = deriveDesktopStreamId(context.sessionId, {
                displayId: targetDisplay.id,
                metadata: finalResult._meta,
              });
              await liveStreamActionService.annotateLiveStreamWithAction(
                context.agentId,
                context.sessionId,
                desktopStreamId,
                finalResult
              );
              console.log(
                `✅ [AppClick] Annotated desktop stream ${desktopStreamId} for display ${targetDisplay.id}`
              );
            } else {
              console.warn(
                `⚠️  [AppClick] Could not find display containing click at (${screenX}, ${screenY})`
              );
            }
          } catch (error) {
            console.warn('⚠️  [AppClick] Failed to annotate desktop stream:', error);
          }
        } catch (error) {
          console.warn('⚠️  [AppClick] Failed to annotate live stream:', error);
        }
      }

      return finalResult;
    } catch (error: any) {
      console.error(`❌ [AppClick] Error:`, error);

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

  private buildScreenshotEntries(options: {
    preWindowCapture: Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>> | null;
    postWindowCapture: Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>> | null;
    preDisplayCapture: Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>> | null;
    postDisplayCapture: Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>> | null;
    bundleId: string;
    appName: string;
    coordinateSystem: 'screen' | 'window';
    screenCoordinates: { x: number; y: number };
    windowCoordinates?: { x: number; y: number } | null;
    coordinateSummary: string;
    sessionId?: string;
  }): Array<{
    type: 'resource_link';
    name: string;
    description: string;
    uri: string;
    _meta: Record<string, unknown>;
  }> {
    const entries: Array<{
      type: 'resource_link';
      name: string;
      description: string;
      uri: string;
      _meta: Record<string, unknown>;
    }> = [];

    const isDisplayCapture = (
      capture:
        | Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>>
        | Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>>
    ): capture is Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>> =>
      (capture as any)?.displayId !== undefined;

    const buildEntry = (
      capture:
        | Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>>
        | Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>>,
      phase: ClickPhase,
      kind: 'window' | 'desktop'
    ) => {
      const annotationData = this.deriveAnnotationInput({
        capture,
        screenCoordinates: options.screenCoordinates,
        windowCoordinates: options.windowCoordinates,
      });

      const annotationIdBase = [
        options.sessionId ?? 'session',
        options.bundleId ?? 'app',
        isDisplayCapture(capture) ? capture.displayId : capture.windowId,
        phase,
        kind,
      ]
        .filter(Boolean)
        .join(':');

      const sessionAssetUri =
        this.toSessionAssetUri(capture.screenshotPath) ?? capture.screenshotPath;
      return buildClickResourceLink({
        name: `${phase === 'before' ? 'Before' : 'After'} ${kind === 'desktop' ? 'desktop' : 'window'} click — ${options.appName}`,
        description: `${phase === 'before' ? 'Captured before' : 'Captured after'} clicking at ${options.coordinateSummary}`,
        uri: sessionAssetUri,
        sessionAssetUri,
        screenshotPath: capture.screenshotPath,
        clickPhase: phase,
        coordinateSystem: options.coordinateSystem,
        screenCoordinates: options.screenCoordinates,
        windowCoordinates: annotationData.windowCoordinates ?? undefined,
        displayCoordinates: annotationData.displayCoordinates ?? undefined,
        windowBounds: capture.bounds,
        bundleId: options.bundleId,
        windowId: isDisplayCapture(capture) ? undefined : capture.windowId,
        displayId: isDisplayCapture(capture) ? capture.displayId : undefined,
        annotationInput: annotationData.annotation ?? undefined,
        annotationLabel: `${options.appName} click`,
        annotationText: options.coordinateSummary,
        annotationId: `${annotationIdBase}-${Date.now()}`,
        metadata: {
          appName: options.appName,
          toolName: this.id,
          screenshotPhase: phase,
          captureKind: kind,
        },
      });
    };

    if (options.preWindowCapture) {
      entries.push(buildEntry(options.preWindowCapture, 'before', 'window'));
    }

    if (options.postWindowCapture) {
      entries.push(buildEntry(options.postWindowCapture, 'after', 'window'));
    }

    if (options.preDisplayCapture) {
      entries.push(buildEntry(options.preDisplayCapture, 'before', 'desktop'));
    }

    if (options.postDisplayCapture) {
      entries.push(buildEntry(options.postDisplayCapture, 'after', 'desktop'));
    }

    return entries;
  }

  private deriveAnnotationInput(options: {
    capture:
      | Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>>
      | Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>>;
    screenCoordinates: { x: number; y: number };
    windowCoordinates?: { x: number; y: number } | null;
  }): {
    annotation: ClickAnnotationInput | null;
    windowCoordinates: { x: number; y: number } | null;
    displayCoordinates?: { x: number; y: number; displayId?: number } | null;
  } {
    const { capture, screenCoordinates } = options;
    const frameWidth = capture.bounds.width;
    const frameHeight = capture.bounds.height;
    if (!Number.isFinite(frameWidth) || !Number.isFinite(frameHeight)) {
      return { annotation: null, windowCoordinates: null };
    }

    const isDisplay = (capture as any)?.displayId !== undefined;

    const relativeCoordinates =
      options.windowCoordinates ??
      this.computeRelativeCoordinates(screenCoordinates, capture.bounds);

    if (!relativeCoordinates) {
      return {
        annotation: null,
        windowCoordinates: null,
        displayCoordinates: isDisplay
          ? {
              x: screenCoordinates.x - capture.bounds.x,
              y: screenCoordinates.y - capture.bounds.y,
              displayId: (capture as any).displayId,
            }
          : null,
      };
    }

    const annotation: ClickAnnotationInput = {
      frameWidth,
      frameHeight,
      pointX: relativeCoordinates.x,
      pointY: relativeCoordinates.y,
    };

    return {
      annotation,
      windowCoordinates: isDisplay ? null : relativeCoordinates,
      displayCoordinates: isDisplay
        ? {
            x: relativeCoordinates.x,
            y: relativeCoordinates.y,
            displayId: (capture as any).displayId,
          }
        : null,
    };
  }

  private computeRelativeCoordinates(
    screenCoordinates: { x: number; y: number },
    bounds: { x: number; y: number; width: number; height: number }
  ): { x: number; y: number } | null {
    if (!bounds) {
      return null;
    }
    const relativeX = screenCoordinates.x - bounds.x;
    const relativeY = screenCoordinates.y - bounds.y;

    if (relativeX < 0 || relativeY < 0 || relativeX > bounds.width || relativeY > bounds.height) {
      return null;
    }

    return { x: relativeX, y: relativeY };
  }

  private async captureDisplayContainingPoint(
    context: ToolExecutionContext | undefined,
    screenX: number,
    screenY: number
  ): Promise<Awaited<ReturnType<AppClickTool['captureDisplayScreenshot']>> | null> {
    try {
      const displays = await this.desktopService.getDisplays();
      if (!displays || displays.length === 0) {
        return null;
      }

      const target = this.findDisplayForPoint(displays, screenX, screenY);
      if (!target) {
        return null;
      }

      return await this.captureDisplayScreenshot(target, context, {
        recordLatest: false,
      });
    } catch (error) {
      console.warn('⚠️  [AppClick] Failed to capture display fallback screenshot:', error);
      return null;
    }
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

  private async captureWindowWithGrace(
    window: DesktopWindow,
    context: ToolExecutionContext | undefined,
    options: { appName: string; bundleId: string; recordLatest?: boolean },
    warnings: string[],
    phase: 'before' | 'after'
  ): Promise<Awaited<ReturnType<AppClickTool['captureWindowScreenshot']>> | null> {
    const timeoutMs = AppClickTool.CAPTURE_TIMEOUT_MS;
    const timeoutMessage = `${phase} window capture timed out after ${timeoutMs}ms`;
    try {
      return await this.withTimeout(
        () =>
          this.captureWindowScreenshot(window, context, {
            appName: options.appName,
            bundleId: options.bundleId,
            recordLatest: options.recordLatest ?? false,
          }),
        timeoutMs,
        timeoutMessage
      );
    } catch (error) {
      if (this.isRecoverableCaptureError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(message);
        console.warn(`⚠️  [AppClick] ${message}`);
        return null;
      }
      throw error;
    }
  }

  private async captureApplicationScreenshotWithGrace(
    bundleId: string,
    context: ToolExecutionContext | undefined,
    appName: string,
    warnings: string[]
  ): Promise<Awaited<ReturnType<AppClickTool['captureApplicationScreenshot']>> | null> {
    const timeoutMs = AppClickTool.CAPTURE_TIMEOUT_MS;
    const timeoutMessage = `Application capture timed out after ${timeoutMs}ms`;
    try {
      return await this.withTimeout(
        () =>
          this.captureApplicationScreenshot(bundleId, context, {
            appName,
          }),
        timeoutMs,
        timeoutMessage
      );
    } catch (error) {
      if (this.isRecoverableCaptureError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(message);
        console.warn(`⚠️  [AppClick] ${message}`);
        return null;
      }
      throw error;
    }
  }

  private isRecoverableCaptureError(error: unknown): boolean {
    if (!(error instanceof Error) || !error.message) {
      return false;
    }
    const message = error.message.toLowerCase();
    return (
      message.includes('thumbnail is empty') ||
      message.includes('screen recording permission') ||
      message.includes('timed out') ||
      message.includes('could not create image from display') ||
      message.includes('failed to capture window') ||
      message.includes('failed to capture display')
    );
  }

  private async withTimeout<T>(
    fn: () => Promise<T>,
    timeoutMs: number,
    timeoutMessage: string
  ): Promise<T> {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error(timeoutMessage));
      }, timeoutMs);

      fn()
        .then(value => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(value);
        })
        .catch(error => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
  }
}
