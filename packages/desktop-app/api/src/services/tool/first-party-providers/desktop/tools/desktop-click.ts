import { CallToolResult } from '@aglit-ai/types';

import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { ClickType, ClickActionType, DisplayInfo } from '../types';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  buildClickResourceLink,
  ClickAnnotationInput,
  ClickPhase,
} from '../../../../../utils/click-annotation';

const CLICK_TYPE_VALUES: ClickActionType[] = ['left', 'right', 'double', 'touchpad_expand'];

export class DesktopClickTool extends BaseDesktopTool {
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
    return 'Click anywhere on the desktop using global screen coordinates or coordinates relative to a specific display.';
  }

  get shortDescription(): string {
    return 'Global desktop click';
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
        coordinateSystem: {
          type: 'string',
          enum: ['screen', 'display'],
          description:
            'Interpret coordinates as either absolute screen coordinates or relative to a specific display.',
          default: 'screen',
        },
        x: {
          type: 'number',
          description:
            "X coordinate in pixels. For display-relative clicks, 0 starts at the display's left edge.",
        },
        y: {
          type: 'number',
          description:
            "Y coordinate in pixels. For display-relative clicks, 0 starts at the display's top edge.",
        },
        displayId: {
          type: 'number',
          description:
            'Optional display identifier from `1p_desktop_view_screens` or `1p_desktop_get_displays` when using display-relative coordinates.',
        },
        screenIndex: {
          type: 'number',
          description:
            'Optional 1-based display index to use when `displayId` is not provided. Falls back to the primary display when omitted.',
        },
        clickType: {
          type: 'string',
          enum: CLICK_TYPE_VALUES,
          description:
            'Mouse button to use (default: left). Use "touchpad_expand" for macOS smart zoom gesture.',
          default: 'left',
        },
        moveCursorFirst: {
          type: 'boolean',
          description: 'Whether to move the cursor before clicking (default: true).',
          default: true,
        },
      },
      required: ['x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.coordinateSystem && !['screen', 'display'].includes(args.coordinateSystem)) {
      throw new Error('coordinateSystem must be either "screen" or "display"');
    }

    if (args.clickType && !CLICK_TYPE_VALUES.includes(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double, touchpad_expand');
    }

    if (args.displayId !== undefined && typeof args.displayId !== 'number') {
      throw new Error('displayId must be a number when provided');
    }

    if (args.screenIndex !== undefined && typeof args.screenIndex !== 'number') {
      throw new Error('screenIndex must be a number when provided');
    }
  }

  private resolveDisplay(
    displays: DisplayInfo[],
    displayId?: number,
    screenIndex?: number
  ): DisplayInfo | null {
    if (typeof displayId === 'number') {
      const match = displays.find(display => display.id === displayId);
      if (match) {
        return match;
      }
    }

    if (typeof screenIndex === 'number') {
      const index = Math.max(1, Math.floor(screenIndex));
      const match = displays[index - 1];
      if (match) {
        return match;
      }
    }

    return displays.find(display => display.primary) ?? displays[0] ?? null;
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.desktopService.checkPlatformSupported();
    this.validateArgs(args);

    const coordinateSystem: 'screen' | 'display' =
      args.coordinateSystem === 'display' ? 'display' : 'screen';
    const inputX = args.x;
    const inputY = args.y;
    const clickType: ClickActionType = (args.clickType as ClickActionType) || 'left';
    const moveCursorFirst = args.moveCursorFirst !== false;

    let screenX = inputX;
    let screenY = inputY;
    let targetDisplay: DisplayInfo | null = null;

    let availableDisplays: DisplayInfo[] | null = null;

    if (coordinateSystem === 'display') {
      availableDisplays = await this.desktopService.getDisplays();
      if (!availableDisplays || availableDisplays.length === 0) {
        return this.formatErrorResult('No displays available to interpret display-relative coordinates.');
      }

      targetDisplay = this.resolveDisplay(availableDisplays, args.displayId, args.screenIndex);
      if (!targetDisplay) {
        return this.formatErrorResult(
          'Unable to resolve display. Provide a valid displayId or screenIndex.',
          { displayId: args.displayId, screenIndex: args.screenIndex }
        );
      }

      if (
        inputX < 0 ||
        inputY < 0 ||
        inputX >= targetDisplay.bounds.width ||
        inputY >= targetDisplay.bounds.height
      ) {
        return this.formatErrorResult(
          `Display-relative coordinates must fall within the display bounds (width ${targetDisplay.bounds.width}, height ${targetDisplay.bounds.height}).`,
          { coordinateSystem, x: inputX, y: inputY, display: targetDisplay }
        );
      }

      screenX = targetDisplay.bounds.x + inputX;
      screenY = targetDisplay.bounds.y + inputY;
    }

    if (screenX < 0 || screenY < 0) {
      return this.formatErrorResult('Screen coordinates must be non-negative', {
        coordinateSystem,
        x: screenX,
        y: screenY,
      });
    }

    const validation = await this.desktopService.validateCoordinates(screenX, screenY);
    if (!validation.valid) {
      let reason = validation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
      if (validation.suggestedBounds) {
        const bounds = validation.suggestedBounds;
        reason +=
          `\n\nValid coordinate range:\n` +
          `X: ${bounds.minX} to ${bounds.maxX}\n` +
          `Y: ${bounds.minY} to ${bounds.maxY}`;
      }
      return this.formatErrorResult(reason, {
        coordinateSystem,
        x: screenX,
        y: screenY,
        display: targetDisplay ?? undefined,
      });
    }

    console.log(
      `🖱️  [DesktopClick] Clicking at screen (${screenX}, ${screenY}) using ${clickType} button` +
        (targetDisplay ? ` (Display ${targetDisplay.id})` : '')
    );

    if (!availableDisplays) {
      availableDisplays = await this.desktopService.getDisplays();
    }

    type DisplayCapture = Awaited<ReturnType<DesktopClickTool['captureDisplayScreenshot']>>;

    const captureDisplay = targetDisplay ?? this.findDisplayForPoint(availableDisplays ?? [], screenX, screenY);

    let preClickCapture: DisplayCapture | null = null;
    if (captureDisplay) {
      try {
        preClickCapture = await this.captureDisplayScreenshot(captureDisplay, context, {
          recordLatest: false,
        });
      } catch (error) {
        console.warn('⚠️  [DesktopClick] Failed to capture pre-click display screenshot:', error);
      }
    }

    if (moveCursorFirst) {
      await this.desktopService.moveCursor(screenX, screenY);
      await new Promise(resolve => setTimeout(resolve, 30));
    }

    let method: string;
    if (clickType === 'touchpad_expand') {
      await this.desktopService.touchpadExpand(screenX, screenY);
      method = 'touchpad_expand';
      console.log('✅ [DesktopClick] Touchpad expand gesture executed');
    } else {
      await this.desktopService.click(screenX, screenY, clickType);
      method = this.desktopService.getAutomationMethod();
      console.log(`✅ [DesktopClick] Click executed using ${method}`);
    }

    let postClickCapture: DisplayCapture | null = null;
    if (captureDisplay) {
      try {
        postClickCapture = await this.captureDisplayScreenshot(captureDisplay, context, {
          recordLatest: true,
        });
      } catch (error) {
        console.warn('⚠️  [DesktopClick] Failed to capture post-click display screenshot:', error);
      }
    }

    const metadata = {
      coordinateSystem,
      clickType,
      screenCoordinates: { x: screenX, y: screenY },
      displayCoordinates:
        coordinateSystem === 'display'
          ? { x: inputX, y: inputY, displayId: targetDisplay?.id }
          : undefined,
      display: targetDisplay ?? undefined,
      method,
      timestamp: new Date().toISOString(),
    };

    const summaryLines = [
      clickType === 'touchpad_expand'
        ? 'Desktop touchpad expand gesture executed'
        : `Desktop click performed using ${clickType} button`,
      `**Screen coordinates:** (${screenX}, ${screenY})`,
      `**Coordinate system:** ${coordinateSystem}`,
      `**Method:** ${method}`,
    ];

    if (coordinateSystem === 'display' && targetDisplay) {
      summaryLines.push(`**Display:** ${targetDisplay.id}${targetDisplay.primary ? ' (Primary)' : ''}`);
      summaryLines.push(
        `**Display bounds:** x:${targetDisplay.bounds.x}, y:${targetDisplay.bounds.y}, width:${targetDisplay.bounds.width}, height:${targetDisplay.bounds.height}`
      );
      summaryLines.push(`**Display-relative coordinates:** (${inputX}, ${inputY})`);
    }

    const result = this.formatSuccessResult(summaryLines.join('\n'), metadata, {
      action: 'desktop_click',
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
    });

    const screenshotEntries = this.buildDisplayScreenshotEntries({
      preClickCapture,
      postClickCapture,
      display: captureDisplay,
      coordinateSystem,
      screenCoordinates: { x: screenX, y: screenY },
      displayCoordinates:
        coordinateSystem === 'display'
          ? { x: inputX, y: inputY, displayId: captureDisplay?.id }
          : undefined,
      sessionId: context?.sessionId,
    });

    if (screenshotEntries.length === 0) {
      return result;
    }

    const mergedMeta = {
      ...(result._meta ?? {}),
      screenshotAnnotations: [
        ...((Array.isArray((result._meta as any)?.screenshotAnnotations)
          ? ((result._meta as any).screenshotAnnotations as any[])
          : []) ?? []),
        ...screenshotEntries.map(entry => entry._meta),
      ],
    };

    return {
      ...result,
      content: Array.isArray(result.content)
        ? [...result.content, ...screenshotEntries]
        : screenshotEntries,
      _meta: mergedMeta,
    };
  }

  private buildDisplayScreenshotEntries(options: {
    preClickCapture: Awaited<ReturnType<DesktopClickTool['captureDisplayScreenshot']>> | null;
    postClickCapture: Awaited<ReturnType<DesktopClickTool['captureDisplayScreenshot']>> | null;
    display: DisplayInfo | null;
    coordinateSystem: 'screen' | 'display';
    screenCoordinates: { x: number; y: number };
    displayCoordinates?: { x: number; y: number; displayId?: number | string | null } | undefined;
    sessionId?: string;
  }): Array<{
    type: 'resource_link';
    name: string;
    description: string;
    uri: string;
    _meta: Record<string, unknown>;
  }> {
    if (!options.display) {
      return [];
    }

    const entries: Array<{
      type: 'resource_link';
      name: string;
      description: string;
      uri: string;
      _meta: Record<string, unknown>;
    }> = [];

    const buildEntry = (
      capture: Awaited<ReturnType<DesktopClickTool['captureDisplayScreenshot']>>,
      phase: ClickPhase
    ) => {
      const { annotation, relative } = this.deriveDisplayAnnotation({
        capture,
        display: options.display!,
        coordinateSystem: options.coordinateSystem,
        screenCoordinates: options.screenCoordinates,
        displayCoordinates: options.displayCoordinates,
      });

      const annotationId = [
        options.sessionId ?? 'session',
        options.display?.id ?? 'display',
        phase,
      ]
        .filter(Boolean)
        .join(':');

      const sessionAssetUri = this.toSessionAssetUri(capture.screenshotPath) ?? capture.screenshotPath;
      return buildClickResourceLink({
        name: `${phase === 'before' ? 'Before' : 'After'} desktop click`,
        description: `${phase === 'before' ? 'Captured before' : 'Captured after'} clicking at (${options.screenCoordinates.x}, ${options.screenCoordinates.y})`,
        uri: sessionAssetUri,
        sessionAssetUri,
        screenshotPath: capture.screenshotPath,
        clickPhase: phase,
        coordinateSystem: options.coordinateSystem,
        screenCoordinates: options.screenCoordinates,
        displayCoordinates: options.displayCoordinates ?? undefined,
        displayId: options.display?.id,
        annotationInput: annotation ?? undefined,
        annotationLabel: 'Desktop click',
        annotationText: `Click at screen (${options.screenCoordinates.x}, ${options.screenCoordinates.y})`,
        annotationId: `${annotationId}-${Date.now()}`,
        metadata: {
          displayId: options.display?.id,
          toolName: this.id,
          screenshotPhase: phase,
        },
        windowBounds: capture.bounds,
        windowCoordinates: relative ?? undefined,
      });
    };

    if (options.preClickCapture) {
      entries.push(buildEntry(options.preClickCapture, 'before'));
    }

    if (options.postClickCapture) {
      entries.push(buildEntry(options.postClickCapture, 'after'));
    }

    return entries;
  }

  private deriveDisplayAnnotation(options: {
    capture: Awaited<ReturnType<DesktopClickTool['captureDisplayScreenshot']>>;
    display: DisplayInfo;
    coordinateSystem: 'screen' | 'display';
    screenCoordinates: { x: number; y: number };
    displayCoordinates?: { x: number; y: number; displayId?: number | string | null };
  }): { annotation: ClickAnnotationInput | null; relative: { x: number; y: number } | null } {
    const bounds = {
      x: options.display.bounds.x,
      y: options.display.bounds.y,
      width: options.display.bounds.width,
      height: options.display.bounds.height,
    };

    const relative = (() => {
      if (options.coordinateSystem === 'display' && options.displayCoordinates) {
        return {
          x: options.displayCoordinates.x,
          y: options.displayCoordinates.y,
        };
      }

      return this.computeRelativeDisplayCoordinates(options.screenCoordinates, bounds);
    })();

    if (!relative) {
      return { annotation: null, relative: null };
    }

    return {
      annotation: {
        frameWidth: bounds.width,
        frameHeight: bounds.height,
        pointX: relative.x,
        pointY: relative.y,
      },
      relative,
    };
  }

  private computeRelativeDisplayCoordinates(
    screenCoordinates: { x: number; y: number },
    bounds: { x: number; y: number; width: number; height: number }
  ): { x: number; y: number } | null {
    const relativeX = screenCoordinates.x - bounds.x;
    const relativeY = screenCoordinates.y - bounds.y;
    if (
      relativeX < 0 ||
      relativeY < 0 ||
      relativeX > bounds.width ||
      relativeY > bounds.height
    ) {
      return null;
    }
    return { x: relativeX, y: relativeY };
  }

  private findDisplayForPoint(
    displays: DisplayInfo[],
    x: number,
    y: number
  ): DisplayInfo | null {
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
