import { CallToolResult } from '@aglit-ai/types';

import { BaseDesktopTool, extractReasonFromArgs } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { ClickActionType, DisplayInfo } from '../types';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { createClickAnnotationMetadata } from '../../../../../utils/click-annotation';
import type { ClickAnnotationMetadata } from '../../../../../utils/click-annotation';

const CLICK_TYPE_VALUES: ClickActionType[] = ['left', 'right', 'double', 'touchpad_expand'];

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
    return 'Click on Desktop';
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
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are clicking here (e.g., "open menu", "select file", "close dialog")',
        },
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
            'Optional display identifier from `p1_desktop_visual_analysis` or `p1_desktop_get_displays` when using display-relative coordinates.',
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

    if (
      args.displayId !== undefined &&
      (typeof args.displayId !== 'number' || !Number.isFinite(args.displayId))
    ) {
      throw new Error('displayId must be a finite number when provided');
    }

    if (args.screenIndex !== undefined && typeof args.screenIndex !== 'number') {
      throw new Error('screenIndex must be a number when provided');
    }
  }

  private resolveDisplay(
    displays: DisplayInfo[],
    displayId?: string,
    screenIndex?: number
  ): DisplayInfo | null {
    if (typeof displayId === 'string') {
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
        return this.formatErrorResult(
          'No displays available to interpret display-relative coordinates.'
        );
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

    const captureDisplay =
      targetDisplay ?? this.findDisplayForPoint(availableDisplays ?? [], screenX, screenY);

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

    // Capture desktop frame after click if we have context
    if (context?.agentId && context?.sessionId && captureDisplay) {
      try {
        const { deriveDesktopStreamId } = await import(
          '../../../../provider/support/tool-event-service'
        );
        const streamId = deriveDesktopStreamId(context.sessionId, {
          displayId: captureDisplay.id,
        });
        await this.desktopService.captureDesktopFrame({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          displayId: captureDisplay.id,
        });
      } catch (error) {
        console.warn('⚠️  [DesktopClick] Failed to capture frame:', error);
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
      summaryLines.push(
        `**Display:** ${targetDisplay.id}${targetDisplay.primary ? ' (Primary)' : ''}`
      );
      summaryLines.push(
        `**Display bounds:** x:${targetDisplay.bounds.x}, y:${targetDisplay.bounds.y}, width:${targetDisplay.bounds.width}, height:${targetDisplay.bounds.height}`
      );
      summaryLines.push(`**Display-relative coordinates:** (${inputX}, ${inputY})`);
    }

    const reason: string = extractReasonFromArgs(args, '');
    const toolReason = reason || `Click at (${screenX}, ${screenY})`;

    const result = this.formatSuccessResult(summaryLines.join('\n'), metadata, {
      action: 'desktop_click',
      toolReason,
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      // Include displayId at top level for frontend stream matching
      displayId: captureDisplay?.id ?? targetDisplay?.id,
      display: captureDisplay?.id ?? targetDisplay?.id,
    });

    const annotation =
      captureDisplay &&
      this.buildDisplayAnnotation({
        display: captureDisplay,
        coordinateSystem,
        screenCoordinates: { x: screenX, y: screenY },
        displayCoordinates: coordinateSystem === 'display' ? { x: inputX, y: inputY } : undefined,
      });

    if (!annotation) {
      return result;
    }

    return {
      ...result,
      _meta: {
        ...(result._meta ?? {}),
        annotation,
      },
    };
  }

  private buildDisplayAnnotation(options: {
    display: DisplayInfo;
    coordinateSystem: 'screen' | 'display';
    screenCoordinates: { x: number; y: number };
    displayCoordinates?: { x: number; y: number } | undefined;
  }): ClickAnnotationMetadata | null {
    const bounds = options.display.bounds;
    const relative =
      options.coordinateSystem === 'display' && options.displayCoordinates
        ? options.displayCoordinates
        : {
            x: options.screenCoordinates.x - bounds.x,
            y: options.screenCoordinates.y - bounds.y,
          };

    if (
      !relative ||
      relative.x < 0 ||
      relative.y < 0 ||
      relative.x > bounds.width ||
      relative.y > bounds.height
    ) {
      return null;
    }

    return (
      createClickAnnotationMetadata({
        frameWidth: bounds.width,
        frameHeight: bounds.height,
        pointX: relative.x,
        pointY: relative.y,
        label: `Display ${options.display.id} click`,
        text: `Click at (${options.screenCoordinates.x}, ${options.screenCoordinates.y})`,
      }) ?? null
    );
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
