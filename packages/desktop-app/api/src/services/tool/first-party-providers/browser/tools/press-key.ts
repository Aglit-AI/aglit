import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const BROWSER_KEYS = new Set(['Tab', 'Enter', 'Escape']);

@singleton()
export class BrowserPressKeyTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_press_key';
  }

  get name(): string {
    return 'p1_browser_press_key';
  }

  get shortDescription(): string {
    return 'Press a real key in the active browser tab';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    if (!BROWSER_KEYS.has(args?.key)) {
      throw new Error('key must be one of: Tab, Enter, Escape');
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
      return {
        result: {
          content: [{ type: 'text', text: 'Browser key press failed: sessionId is required.' }],
          isError: true,
          _meta: { action: 'press_key', agentId, windowId },
        },
        skipAutomaticCapture: true,
      };
    }

    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      tabId: this.getTabId(args, context),
      browserProfileId: args?.browserProfileId,
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    });
    const tabId = this.getTabId(args, context) ?? ensured.tabId;
    const key = args.key as 'Tab' | 'Enter' | 'Escape';
    const pressed = await this.browserService.pressBrowserKey(sessionId, key, {
      tabId,
      abortSignal: context?.abortSignal,
    });
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: pressed.success
            ? `Pressed ${key} in browser tab`
            : `Browser key press failed: ${pressed.error || 'Unknown error'}`,
        },
      ],
      isError: !pressed.success,
      _meta: { action: 'press_key', agentId, tabId: pressed.tabId ?? tabId, key },
    };
    return {
      result,
      sessionId,
      skipAutomaticCapture: !pressed.success || args?.skipPostActionPreview === true,
    };
  }
}
