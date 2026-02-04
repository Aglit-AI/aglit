import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type ClickType = 'left' | 'right' | 'double';

const CLICK_TYPES = new Set<ClickType>(['left', 'right', 'double']);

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
export class BrowserClickTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_click';
  }

  get name(): string {
    return 'p1_browser_click';
  }

  get shortDescription(): string {
    return 'Click at coordinates in a browser page';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    if (typeof args?.x !== 'number' || typeof args?.y !== 'number') {
      throw new Error('x and y are required and must be numbers');
    }
    if (args?.clickType && !CLICK_TYPES.has(args.clickType)) {
      throw new Error('clickType must be one of: left, right, double');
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
    const clickType: ClickType = args?.clickType ?? 'left';
    const x = Math.round(args.x);
    const y = Math.round(args.y);

    if (!sessionId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Browser click failed: sessionId is required.',
          },
        ],
        isError: true,
        _meta: {
          action: 'click',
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

    let clickResult: any;
    try {
      clickResult = await this.browserService.clickAtCoordinates(sessionId, x, y, {
        tabId: resolvedTabId,
        clickType,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser click failed: ${message}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'click',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          clickType,
          x,
          y,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    if (clickResult?.success === false) {
      const errorMessage =
        typeof clickResult?.error === 'string' ? clickResult.error : 'Unknown error';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser click failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'click',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          clickType,
          x,
          y,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `🖱️ Clicked at (${x}, ${y})`,
        },
      ],
      isError: false,
      _meta: {
        action: 'click',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        clickType,
        x,
        y,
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
