import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type ScrollDirection = 'up' | 'down' | 'left' | 'right';

const SCROLL_DIRECTIONS = new Set<ScrollDirection>(['up', 'down', 'left', 'right']);

const parseTabId = (value?: string | number | null): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

@singleton()
export class BrowserScrollTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_scroll';
  }

  get name(): string {
    return 'p1_browser_scroll';
  }

  get shortDescription(): string {
    return 'Scroll a browser page by deltas or direction';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    const hasDelta =
      typeof args?.deltaX === 'number' ||
      typeof args?.deltaY === 'number' ||
      typeof args?.amount === 'number';
    const hasDirection = typeof args?.direction === 'string';
    if (!hasDelta && !hasDirection) {
      throw new Error('deltaX/deltaY or direction is required');
    }
    if (args?.direction && !SCROLL_DIRECTIONS.has(args.direction)) {
      throw new Error('direction must be one of: up, down, left, right');
    }
    if (args?.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = this.resolveAgentId(args, context);
    const sessionId = context?.sessionId;
    const windowId = this.getBrowserTabOrWindowId(args, context);

    if (!sessionId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Browser scroll failed: sessionId is required.',
          },
        ],
        isError: true,
        _meta: {
          action: 'scroll',
          agentId,
          windowId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      browserProfileId: args?.browserProfileId,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const resolvedTabId = this.getTabId(args) ?? parseTabId(resolvedWindowId);

    const rawDeltaX = typeof args.deltaX === 'number' ? args.deltaX : 0;
    const rawDeltaY = typeof args.deltaY === 'number' ? args.deltaY : 0;
    const amount =
      typeof args.amount === 'number' && Number.isFinite(args.amount) ? args.amount : 120;
    let deltaX = rawDeltaX;
    let deltaY = rawDeltaY;

    if (!deltaX && !deltaY && args.direction) {
      const direction = args.direction as ScrollDirection;
      switch (direction) {
        case 'up':
          deltaY = -amount;
          break;
        case 'down':
          deltaY = amount;
          break;
        case 'left':
          deltaX = -amount;
          break;
        case 'right':
          deltaX = amount;
          break;
        default:
          break;
      }
    }

    if (!deltaX && !deltaY) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Browser scroll skipped: deltaX/deltaY resolved to 0.',
          },
        ],
        isError: false,
        _meta: {
          action: 'scroll',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    try {
      await this.browserService.scrollBy(
        sessionId,
        { deltaX, deltaY },
        {
          tabId: resolvedTabId,
          x: typeof args.x === 'number' ? Math.round(args.x) : undefined,
          y: typeof args.y === 'number' ? Math.round(args.y) : undefined,
        }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser scroll failed: ${message}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'scroll',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          deltaX,
          deltaY,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `🧭 Scrolled (${Math.round(deltaX)}, ${Math.round(deltaY)})`,
        },
      ],
      isError: false,
      _meta: {
        action: 'scroll',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        deltaX,
        deltaY,
      },
    };

    const session = this.browserService.getSession(sessionId);
    return {
      result,
      sessionId,
      captureUrl: session?.page?.url() ?? undefined,
    };
  }
}
