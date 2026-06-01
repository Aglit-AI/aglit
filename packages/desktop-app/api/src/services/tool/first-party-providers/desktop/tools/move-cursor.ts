import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { dispatchDirectMacMove } from '../utils/direct-macos-input';

const virtualCursorBySession = new Map<string, { x: number; y: number; updatedAt: string }>();

/**
 * Move Cursor tool - moves the mouse cursor to specific coordinates
 */
export class MoveCursorTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_move_cursor';
  }

  get name(): string {
    return 'p1_desktop_move_cursor';
  }

  get displayName(): string {
    return 'Move Cursor';
  }

  get description(): string {
    return 'Move cursor to x,y coordinates without clicking. Use get_displays for bounds.';
  }

  get shortDescription(): string {
    return 'Move mouse cursor to coordinates';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.x < 0 || args.y < 0) {
      throw new Error('x and y must be non-negative');
    }

    if (args.virtual !== undefined && typeof args.virtual !== 'boolean') {
      throw new Error('virtual must be a boolean when provided');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      this.desktopService.checkPlatformSupported();

      // Validate arguments
      this.validateArgs(args);

      const x = args.x;
      const y = args.y;
      const virtual = args.virtual === true;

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
        return this.formatErrorResult(errorMsg, { x, y, validation });
      }

      if (virtual) {
        const updatedAt = new Date().toISOString();
        const sessionKey =
          context?.agentId && context?.sessionId
            ? `${context.agentId}:${context.sessionId}`
            : '__global__';
        virtualCursorBySession.set(sessionKey, { x, y, updatedAt });
        console.log(`🖱️  [MoveCursor] Updated virtual cursor to (${x}, ${y})`);

        return this.formatSuccessResult(
          `Virtual cursor moved to (${x}, ${y})\n\n` +
            `**Coordinates:** (${x}, ${y})\n` +
            `**Input Mode:** Virtual (real cursor unchanged)`,
          {
            x,
            y,
            virtual: true,
            inputMode: 'virtual',
            timestamp: updatedAt,
          },
          {
            action: 'move_cursor',
            appId: 'desktop',
            desktopAppleBundleId: 'desktop',
            desktopStreamMode: 'desktop',
            visualTarget: 'desktop',
            x,
            y,
            virtual: true,
            inputMode: 'virtual',
            timestamp: updatedAt,
          }
        );
      }

      console.log(`🖱️  [MoveCursor] Moving cursor to (${x}, ${y})`);

      let method = this.desktopService.getAutomationMethod();
      let inputMode: 'direct' | 'global_event' = 'global_event';
      try {
        await dispatchDirectMacMove(x, y);
        method = 'direct_macos_helper';
        inputMode = 'direct';
      } catch (directError) {
        if (process.platform === 'darwin') {
          console.warn(
            '⚠️  [MoveCursor] Direct macOS move failed; falling back to standard automation:',
            directError instanceof Error ? directError.message : directError
          );
        }
        await this.desktopService.moveCursor(x, y);
        method = this.desktopService.getAutomationMethod();
      }

      console.log(`✅ [MoveCursor] Cursor moved using ${method}`);

      return this.formatSuccessResult(
        `Cursor moved to (${x}, ${y})\n\n` +
          `**Method:** ${method}\n` +
          `**Coordinates:** (${x}, ${y})\n` +
          `**Input Mode:** ${
            inputMode === 'direct'
              ? 'Direct macOS helper (no explicit focus)'
              : 'Global event stream'
          }`,
        {
          x,
          y,
          method,
          inputMode,
          virtual: false,
          timestamp: new Date().toISOString(),
        },
        {
          action: 'move_cursor',
          appId: 'desktop',
          desktopAppleBundleId: 'desktop',
          desktopStreamMode: 'desktop',
          visualTarget: 'desktop',
          x,
          y,
          virtual: false,
          inputMode,
        }
      );
    } catch (error: any) {
      console.error(`❌ [MoveCursor] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to move cursor', {
        x: args.x,
        y: args.y,
      });
    }
  }
}
