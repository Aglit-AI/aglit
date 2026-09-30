import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const MAX_SELECTOR_LENGTH = 1000;

@singleton()
export class BrowserSelectOptionTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_select_option';
  }

  get name(): string {
    return 'p1_browser_select_option';
  }

  get shortDescription(): string {
    return 'Choose an option in a native browser select control';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    if (typeof args?.selector !== 'string' || !args.selector.trim()) {
      throw new Error('selector is required');
    }
    if (args.selector.length > MAX_SELECTOR_LENGTH) {
      throw new Error(`selector is too long (max ${MAX_SELECTOR_LENGTH} characters)`);
    }
    if (typeof args?.value !== 'string') {
      throw new Error('value must be a string');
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
          content: [
            { type: 'text', text: 'Browser option selection failed: sessionId is required.' },
          ],
          isError: true,
          _meta: { action: 'select_option', agentId, windowId },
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
    const resolvedWindowId = ensured.windowId ?? windowId;
    const tabId = this.getTabId(args, context) ?? ensured.tabId;
    const selector = args.selector.trim();
    const value = args.value as string;
    const script = `(() => {
      const selector = ${JSON.stringify(selector)};
      const value = ${JSON.stringify(value)};
      const matches = Array.from(document.querySelectorAll(selector));
      if (matches.length !== 1 || !(matches[0] instanceof HTMLSelectElement)) {
        return { ok: false, error: 'Selector must match exactly one native <select> element', matched: matches.length };
      }
      const select = matches[0];
      const style = getComputedStyle(select);
      const rect = select.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
        return { ok: false, error: 'Select control is not visible' };
      }
      if (select.matches(':disabled')) {
        return { ok: false, error: 'Select control is disabled' };
      }
      const option = Array.from(select.options).find(item => item.value === value);
      if (!option) return { ok: false, error: 'Option value was not found' };
      if (option.matches(':disabled')) return { ok: false, error: 'Option is disabled' };
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      if (!setter) return { ok: false, error: 'Native select value setter is unavailable' };
      setter.call(select, value);
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      if (select.value !== value) return { ok: false, error: 'Select did not retain the requested value' };
      return { ok: true, value: select.value, selectedLabel: option.label };
    })()`;
    const executed = await this.browserService.executeJavaScript(resolvedWindowId, script, {
      tabId,
      controlIndicatorMutation: true,
    });
    const payload = executed.returnValue as
      | { ok?: boolean; error?: string; value?: string; selectedLabel?: string }
      | undefined;
    const success = executed.success && payload?.ok === true;
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: success
            ? `Selected option ${value} in ${selector}`
            : `Browser option selection failed: ${executed.error || payload?.error || 'Unknown error'}`,
        },
      ],
      isError: !success,
      _meta: {
        action: 'select_option',
        agentId,
        tabId,
        selector,
        value,
        ...(success ? { selectedLabel: payload?.selectedLabel } : {}),
      },
    };
    return { result, sessionId, skipAutomaticCapture: !success || args?.skipPostActionPreview === true };
  }
}
