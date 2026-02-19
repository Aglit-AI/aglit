import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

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
export class BrowserTypeTextTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_type_text';
  }

  get name(): string {
    return 'p1_browser_type_text';
  }

  get shortDescription(): string {
    return 'Type text into the active element in a browser page';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    if (typeof args?.text !== 'string') {
      throw new Error('text is required and must be a string');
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
    const text = args.text as string;

    if (!sessionId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Browser type failed: sessionId is required.',
          },
        ],
        isError: true,
        _meta: {
          action: 'type_text',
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

    const pressEnter = Boolean(args?.submit_command);
    const clearBehavior = args?.clear_before_type ? 'selectAllDelete' : 'none';

    let typeResult: any;
    try {
      typeResult = await this.browserService.typeWithSpecialKeys(sessionId, text, {
        pressEnter,
        clearBehavior,
        tabId: resolvedTabId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser type failed: ${message}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'type_text',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          text,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    if (typeResult?.success === false) {
      const errorMessage =
        typeof typeResult?.error === 'string' ? typeResult.error : 'Unknown error';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser type failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'type_text',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          text,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const typingMethod =
      typeof typeResult?.typingMethod === 'string' && typeResult.typingMethod.trim().length > 0
        ? typeResult.typingMethod.trim()
        : 'unknown';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `⌨️ Typed ${text.length} character${text.length === 1 ? '' : 's'} (${typingMethod})`,
        },
      ],
      isError: false,
      _meta: {
        action: 'type_text',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        text,
        typingMethod,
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
