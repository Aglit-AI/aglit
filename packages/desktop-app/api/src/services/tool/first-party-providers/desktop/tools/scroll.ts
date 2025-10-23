import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';

/**
 * Scroll tool - performs scroll operations in the active window or at specific coordinates
 */
export class ScrollTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_scroll';
  }

  get name(): string {
    return '1p_desktop_scroll';
  }

  get description(): string {
    return 'Scroll in the currently focused window or at specific coordinates. Useful for navigating long lists, documents, or web pages. Supports vertical and horizontal scrolling.';
  }

  get shortDescription(): string {
    return 'Scroll desktop window';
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
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Direction to scroll',
        },
        amount: {
          type: 'number',
          description: 'Amount to scroll in pixels (default: 100, range: 1-1000)',
          default: 100,
          minimum: 1,
          maximum: 1000,
        },
        x: {
          type: 'number',
          description:
            'Optional X coordinate where to perform scroll (defaults to current mouse position)',
        },
        y: {
          type: 'number',
          description:
            'Optional Y coordinate where to perform scroll (defaults to current mouse position)',
        },
        bundleId: {
          type: 'string',
          description:
            'Optional bundle identifier of the target application. If omitted, the current frontmost application is inferred for metadata.',
        },
      },
      required: ['direction'],
    };
  }

  validateArgs(args: any): void {
    if (!args.direction || !['up', 'down', 'left', 'right'].includes(args.direction)) {
      throw new Error('direction must be one of: up, down, left, right');
    }

    if (args.amount !== undefined) {
      if (typeof args.amount !== 'number' || args.amount < 1 || args.amount > 1000) {
        throw new Error('amount must be a number between 1 and 1000 pixels');
      }
    }

    if (args.x !== undefined && (typeof args.x !== 'number' || args.x < 0)) {
      throw new Error('x must be a non-negative number');
    }

    if (args.y !== undefined && (typeof args.y !== 'number' || args.y < 0)) {
      throw new Error('y must be a non-negative number');
    }

    if (args.bundleId !== undefined && typeof args.bundleId !== 'string') {
      throw new Error('bundleId must be a string when provided');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const direction = args.direction as 'up' | 'down' | 'left' | 'right';
      const amount = args.amount || 100;
      const x = args.x;
      const y = args.y;
      const providedBundleId =
        typeof args.bundleId === 'string' && args.bundleId.trim().length > 0
          ? args.bundleId.trim()
          : undefined;
      const bundleId = providedBundleId ?? (await this.getFrontmostBundleId());

      // Validate coordinates if provided
      if (x !== undefined && y !== undefined) {
        const validation = await this.desktopService.validateCoordinates(x, y);
        if (!validation.valid) {
          return this.formatErrorResult(
            `Invalid coordinates: ${validation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
            { x, y, validation }
          );
        }
      }

      const locationStr =
        x !== undefined && y !== undefined ? `at (${x}, ${y})` : 'at current cursor position';
      console.log(`🖱️  [Scroll] Scrolling ${direction} by ${amount}px ${locationStr}`);

      // Try cliclick first for better support
      const hasCliclick = await this.desktopService.hasCliclick();
      let method = 'unknown';

      if (hasCliclick) {
        await this.performCliclickScroll(direction, amount, x, y);
        method = 'cliclick';
        console.log(`✅ [Scroll] Scroll performed using cliclick`);
      } else {
        await this.performAppleScriptScroll(direction, amount, x, y);
        method = 'applescript';
        console.log(`✅ [Scroll] Scroll performed using AppleScript`);
        console.log(
          `ℹ️  [Scroll] For better scrolling support, install cliclick: brew install cliclick`
        );
      }

      const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

      return this.formatSuccessResult(
        `Scrolled ${direction} by ${amount}px\n\n` +
          `**Direction:** ${direction}\n` +
          `**Amount:** ${amount}px\n` +
          `**Location:** ${locationStr}\n` +
          `**Method:** ${method}\n` +
          `${!hasCliclick ? '\n**Tip:** Install cliclick for better scrolling: `brew install cliclick`' : ''}`,
        {
          direction,
          amount,
          x,
          y,
          method,
          hasCliclick,
          timestamp: new Date().toISOString(),
        },
        {
          action: 'scroll',
          source,
          ...(bundleId ? { bundleId } : {}),
        }
      );
    } catch (error: any) {
      console.error(`❌ [Scroll] Error:`, error);
      return this.formatErrorResult(error.message || 'Scroll operation failed', {
        direction: args.direction,
        amount: args.amount,
        x: args.x,
        y: args.y,
      });
    }
  }

  /**
   * Perform scroll using cliclick
   * cliclick scroll format: w:amount for vertical, h:amount for horizontal
   * Positive = down/right, negative = up/left
   */
  private async performCliclickScroll(
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
    x?: number,
    y?: number
  ): Promise<void> {
    // Move to position if coordinates provided
    if (x !== undefined && y !== undefined) {
      await this.executeCliclick(`m:${x},${y}`);
      // Small delay to ensure cursor is at position
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    // Calculate scroll amount and axis
    // cliclick uses positive for down/right, negative for up/left
    let scrollAmount = amount;
    let axis = 'w'; // w = vertical wheel, h = horizontal wheel

    switch (direction) {
      case 'up':
        scrollAmount = -amount;
        axis = 'w';
        break;
      case 'down':
        scrollAmount = amount;
        axis = 'w';
        break;
      case 'left':
        scrollAmount = -amount;
        axis = 'h';
        break;
      case 'right':
        scrollAmount = amount;
        axis = 'h';
        break;
    }

    // Perform scroll
    await this.executeCliclick(`${axis}:${scrollAmount}`);
  }

  /**
   * Perform scroll using AppleScript (fallback)
   * Note: AppleScript scrolling is less precise than cliclick
   */
  private async performAppleScriptScroll(
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
    x?: number,
    y?: number
  ): Promise<void> {
    // AppleScript key codes for arrow keys (used for scrolling)
    const keyMap = {
      up: 126,
      down: 125,
      left: 123,
      right: 124,
    };

    const keyCode = keyMap[direction];

    // Move to position if coordinates provided
    if (x !== undefined && y !== undefined) {
      const moveScript = `
        tell application "System Events"
          set the position of the mouse to {${x}, ${y}}
        end tell
      `.trim();
      await this.executeAppleScript(moveScript);
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    // Calculate number of key presses based on amount
    // Each key press scrolls approximately 20-30 pixels, so divide by 25
    const keyPresses = Math.max(1, Math.round(amount / 25));

    // Perform scrolling by simulating arrow key presses
    const script = `
      tell application "System Events"
        repeat ${keyPresses} times
          key code ${keyCode}
          delay 0.02
        end repeat
      end tell
    `.trim();

    await this.executeAppleScript(script);
  }
}
