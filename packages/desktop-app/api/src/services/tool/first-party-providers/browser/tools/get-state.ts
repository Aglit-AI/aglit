import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { saveBrowserState } from '../browser-state-store';

const MAX_ELEMENTS = 80;
const PAGE_STATE_SCRIPT = `(() => {
  const clean = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 180);
  const visible = element => {
    if (element.closest('[aria-hidden="true"], [inert]') || element.matches('input[type="hidden"]')) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' &&
      style.opacity !== '0' && rect.width > 0 && rect.height > 0;
  };
  const selector = element => {
    if (element.id) {
      const byId = '#' + CSS.escape(element.id);
      if (document.querySelectorAll(byId).length === 1) return byId;
    }
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && node !== document.documentElement; node = node.parentElement) {
      const tag = node.tagName.toLowerCase();
      const siblings = node.parentElement
        ? Array.from(node.parentElement.children).filter(child => child.tagName === node.tagName)
        : [];
      parts.unshift(tag + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : ''));
      if (node === document.body) break;
    }
    return parts.join(' > ');
  };
  const role = element => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      return type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' :
        type === 'submit' || type === 'button' || type === 'reset' ? 'button' : 'textbox';
    }
    return tag;
  };
  const name = element => {
    const labelledBy = element.getAttribute('aria-labelledby');
    const labelled = labelledBy && labelledBy.split(/\\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
    return clean(labelled || element.getAttribute('aria-label') ||
      (element.labels && Array.from(element.labels).map(label => label.textContent).join(' ')) ||
      (element.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(element.type) ? element.value : '') ||
      element.getAttribute('alt') || element.getAttribute('title') ||
      element.getAttribute('placeholder') || element.textContent || element.id);
  };
  const dialogs = Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')).filter(visible);
  const root = dialogs[dialogs.length - 1] || document;
  const candidates = root.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="radio"], [role="combobox"], [contenteditable="true"]');
  const all = Array.from(candidates).filter(visible);
  const elements = all.slice(0, ${MAX_ELEMENTS}).map(element => ({
    role: role(element), name: name(element), selector: selector(element),
    ...(element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true' ? { disabled: true } : {}),
    ...(element.type === 'password' ? { sensitive: true } : {}),
    ...(element.tagName === 'SELECT' ? { options: Array.from(element.options).slice(0, 60).map(o => ({value:o.value, label:clean(o.textContent)})) } : {}),
    ...(element.tagName === 'SELECT' ? { value: clean(element.value) } : {}),
    ...(element.tagName === 'INPUT' && !['password', 'hidden'].includes((element.type || '').toLowerCase())
      ? { value: clean(element.value) } : {}),
  }));
  const headings = Array.from(root.querySelectorAll('h1,h2,h3,[role="heading"]'))
    .filter(visible).slice(0, 20).map(element => clean(element.textContent)).filter(Boolean);
  return { url: location.href, title: document.title, headings, elements,
    visibleText: String((root === document ? document.body : root)?.innerText || '').slice(0, 6000),
    totalElements: all.length, truncated: all.length > elements.length };
})()`;

@singleton()
export class BrowserGetStateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_get_state';
  }
  get name(): string {
    return 'p1_browser_get_state';
  }
  get shortDescription(): string {
    return 'Read visible page controls with reusable element IDs';
  }
  get categories(): string[] {
    return ['Browser', 'Read-only', 'Web'];
  }
  get providerId(): string {
    return 'system';
  }

  validateArgs(args: Record<string, unknown>): void {
    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = this.resolveAgentId(args, context);
    const sessionId = context?.sessionId;
    const windowId = this.getBrowserTabOrWindowId(args, context);
    if (!sessionId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'Browser state failed: sessionId is required.',
            },
          ],
          isError: true,
          _meta: { action: 'get_state', agentId, windowId },
        },
        skipAutomaticCapture: true,
      };
    }
    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      tabId: this.getTabId(args),
      browserProfileId: args.browserProfileId,
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const pages = await this.browserService.getAllPages(sessionId);
    const resolvedTabId =
      this.getTabId(args) ??
      ensured.tabId ??
      pages.find(page => page.isActive)?.tabId ??
      pages[0]?.tabId;
    if (typeof resolvedTabId !== 'number') {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'Browser state failed: no active tab. Open or list tabs first.',
            },
          ],
          isError: true,
          _meta: { action: 'get_state', agentId, windowId: resolvedWindowId },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    }
    const execution = await this.browserService.executeJavaScript(
      resolvedWindowId,
      PAGE_STATE_SCRIPT,
      // Cold debugger initialization shares this read deadline. Leave enough time
      // for the bounded page snapshot when the device is under load.
      { tabId: resolvedTabId, timeoutMs: 15_000 }
    );
    const raw = execution.returnValue as Record<string, any> | undefined;
    if (!execution.success || !raw || !Array.isArray(raw.elements)) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Browser state failed: ${execution.error || (raw === null ? 'Page state evaluation returned null' : raw === undefined ? 'Page state evaluation returned undefined' : 'Page state evaluation returned an invalid snapshot (missing elements array)')}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'get_state',
            agentId,
            windowId: resolvedWindowId,
            tabId: resolvedTabId,
          },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    }
    const elements = saveBrowserState({
      agentId,
      sessionId,
      tabId: resolvedTabId,
      windowId: resolvedWindowId,
      url: String(raw.url || ''),
      elements: raw.elements.slice(0, MAX_ELEMENTS).map((item: Record<string, unknown>) => ({
        role: String(item.role || ''),
        name: String(item.name || '').slice(0, 180),
        selector: String(item.selector || ''),
        ...(typeof item.value === 'string' ? { value: item.value.slice(0, 180) } : {}),
        ...(item.disabled === true ? { disabled: true } : {}),
        ...(item.sensitive === true ? { sensitive: true } : {}),
        ...(Array.isArray(item.options) ? { options: item.options } : {}),
      })),
    });
    const state = {
      url: String(raw.url || ''),
      title: String(raw.title || ''),
      headings: Array.isArray(raw.headings) ? raw.headings : [],
      visibleText: String(raw.visibleText || '').slice(0, 6000),
      elements: elements.map(({ selector: _selector, ...element }) => element),
      totalElements: Number(raw.totalElements) || elements.length,
      truncated: raw.truncated === true,
    };
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Page state: ${state.title || state.url}; ${elements.length} controls. Use an elementId with click, type_text, or select_option.`,
        },
      ],
      isError: false,
      _meta: {
        action: 'get_state',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        browserState: state,
      },
    };
    return {
      result,
      sessionId,
      skipAutomaticCapture: args.captureFrame !== true,
    };
  }
}
