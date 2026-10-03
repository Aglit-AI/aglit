import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const MAX_SELECTOR_LENGTH = 1000;
const DEFAULT_MATCH_INDEX = 0;

type SelectorFocusResolution = {
  selector: string;
  matchIndex: number;
  visibleOnly: boolean;
  totalMatched: number;
  candidateCount: number;
  tagName?: string;
  inputType?: string;
  ariaLabel?: string;
  placeholder?: string;
  name?: string;
  id?: string;
  className?: string;
};

const parseBooleanFlag = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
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

  private getMatchIndex(args: any): number {
    const rawValue = args?.matchIndex ?? args?.index;
    if (rawValue === undefined) {
      return DEFAULT_MATCH_INDEX;
    }
    const numeric =
      typeof rawValue === 'number'
        ? rawValue
        : typeof rawValue === 'string' && rawValue.trim().length > 0
          ? Number(rawValue)
          : Number.NaN;
    if (!Number.isInteger(numeric) || numeric < 0) {
      throw new Error('matchIndex must be a non-negative integer');
    }
    return numeric;
  }

  private buildFocusEditableScript(params: {
    selector: string;
    matchIndex: number;
    visibleOnly: boolean;
  }): string {
    const payload = JSON.stringify(params);
    return `(() => {
      const params = ${payload};
      const isVisible = (el) => {
        try {
          if (!(el instanceof HTMLElement)) return false;
          const style = window.getComputedStyle(el);
          if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0;
        } catch {
          return false;
        }
      };
      const isEditable = (el) => {
        try {
          if (!(el instanceof HTMLElement)) return false;
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            const type = (el.type || 'text').toLowerCase();
            return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden'].includes(type);
          }
          if (el.isContentEditable) return true;
          const role = (el.getAttribute('role') || '').toLowerCase();
          return role === 'textbox';
        } catch {
          return false;
        }
      };
      try {
        const allMatches = Array.from(document.querySelectorAll(params.selector)).filter(isEditable);
        const candidates = params.visibleOnly ? allMatches.filter(isVisible) : allMatches;
        const index = Number.isInteger(params.matchIndex) ? params.matchIndex : 0;
        const target = candidates[index];
        if (!target) {
          return {
            ok: false,
            error: 'No editable element found for selector',
            retryable: true,
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        if (target.disabled || target.readOnly) return { ok: false, retryable: true, error: 'Editable element is disabled or read-only' };
        const before = target.getBoundingClientRect();
        if (before.top < 0 || before.left < 0 || before.bottom > innerHeight || before.right > innerWidth) {
          target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        }
        const rect = target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return {
            ok: false,
            error: 'Editable element has no clickable bounds',
            retryable: true,
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const topElement = document.elementFromPoint(x, y);
        if (topElement !== target && !target.contains(topElement)) {
          return {
            ok: false,
            error: 'Editable element is obstructed at its center',
            retryable: true,
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        return {
          ok: true,
          focused: document.activeElement === target || target.contains(document.activeElement),
          x,
          y,
          selector: params.selector,
          matchIndex: index,
          visibleOnly: params.visibleOnly,
          totalMatched: allMatches.length,
          candidateCount: candidates.length,
          tagName: (target.tagName || '').toLowerCase(),
          inputType:
            target instanceof HTMLInputElement
              ? (target.type || '').toLowerCase()
              : '',
          ariaLabel: (target.getAttribute('aria-label') || '').trim(),
          placeholder:
            target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
              ? (target.getAttribute('placeholder') || '').trim()
              : '',
          name:
            target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
              ? (target.getAttribute('name') || '').trim()
              : '',
          id: target.id || '',
          className: typeof target.className === 'string' ? target.className : '',
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })()`;
  }

  private async focusEditableFromSelector(options: {
    sessionId: string;
    windowId: string;
    tabId?: number;
    selector: string;
    matchIndex: number;
    visibleOnly: boolean;
  }): Promise<{ ok: true; resolution: SelectorFocusResolution } | { ok: false; error: string }> {
    const script = this.buildFocusEditableScript({
      selector: options.selector,
      matchIndex: options.matchIndex,
      visibleOnly: options.visibleOnly,
    });
    let jsResult = await this.browserService.executeJavaScript(options.windowId, script, {
      tabId: options.tabId,
    });
    const readinessDeadline = Date.now() + 5000;
    while (
      jsResult.success &&
      jsResult.returnValue?.retryable === true &&
      Date.now() < readinessDeadline
    ) {
      await new Promise(resolve => setTimeout(resolve, 100));
      jsResult = await this.browserService.executeJavaScript(options.windowId, script, {
        tabId: options.tabId,
      });
    }
    if (!jsResult.success) {
      return {
        ok: false,
        error: jsResult.error || 'Failed to focus editable element for selector',
      };
    }

    const payload = (jsResult.returnValue || {}) as Record<string, unknown>;
    if (payload.ok !== true) {
      return {
        ok: false,
        error:
          typeof payload.error === 'string' && payload.error.trim().length > 0
            ? payload.error
            : 'No editable element found for selector',
      };
    }

    const x = Number(payload.x);
    const y = Number(payload.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, error: 'Editable element has no usable click coordinates' };
    }
    const clickResult =
      payload.focused === true
        ? { success: true }
        : await this.browserService.clickAtCoordinates(
            options.sessionId,
            Math.round(x),
            Math.round(y),
            { tabId: options.tabId }
          );
    if (clickResult?.success !== true) {
      return { ok: false, error: clickResult?.error || 'Failed to focus editable element' };
    }

    // A native click acknowledgement is not proof the renderer has applied focus.
    // Poll only the exact intended field; never type into an unrelated editable or
    // replay a click/submission when the input outcome is uncertain.
    const focusScript = `(() => {
      const candidates = Array.from(document.querySelectorAll(${JSON.stringify(options.selector)}))
        .filter(el => el instanceof HTMLElement && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable || el.getAttribute('role') === 'textbox'))
        .filter(el => !${JSON.stringify(options.visibleOnly)} || (el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && getComputedStyle(el).opacity !== '0'));
      const target = candidates[${options.matchIndex}];
      return { ok: Boolean(target && (document.activeElement === target || target.contains(document.activeElement))) };
    })()`;
    const focusDeadline = Date.now() + 1500;
    for (;;) {
      const focus = await this.browserService.executeJavaScript(options.windowId, focusScript, {
        tabId: options.tabId,
      });
      if (focus.success && focus.returnValue?.ok === true) break;
      if (Date.now() >= focusDeadline)
        return {
          ok: false,
          error:
            'Intended editable did not receive native focus; no characters were sent. Inspect the target and any native dialog.',
        };
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    return {
      ok: true,
      resolution: {
        selector: String(payload.selector || options.selector),
        matchIndex:
          typeof payload.matchIndex === 'number' && Number.isInteger(payload.matchIndex)
            ? payload.matchIndex
            : options.matchIndex,
        visibleOnly:
          typeof payload.visibleOnly === 'boolean' ? payload.visibleOnly : options.visibleOnly,
        totalMatched:
          typeof payload.totalMatched === 'number' && Number.isFinite(payload.totalMatched)
            ? payload.totalMatched
            : 0,
        candidateCount:
          typeof payload.candidateCount === 'number' && Number.isFinite(payload.candidateCount)
            ? payload.candidateCount
            : 0,
        tagName: typeof payload.tagName === 'string' ? payload.tagName : undefined,
        inputType: typeof payload.inputType === 'string' ? payload.inputType : undefined,
        ariaLabel: typeof payload.ariaLabel === 'string' ? payload.ariaLabel : undefined,
        placeholder: typeof payload.placeholder === 'string' ? payload.placeholder : undefined,
        name: typeof payload.name === 'string' ? payload.name : undefined,
        id: typeof payload.id === 'string' ? payload.id : undefined,
        className: typeof payload.className === 'string' ? payload.className : undefined,
      },
    };
  }

  validateArgs(args: any): void {
    if (typeof args?.text !== 'string') {
      throw new Error('text is required and must be a string');
    }
    if (args?.typingDelayMs !== undefined && (typeof args.typingDelayMs !== 'number' || !Number.isFinite(args.typingDelayMs) || args.typingDelayMs < 0 || args.typingDelayMs > 1000)) {
      throw new Error('typingDelayMs must be a number between 0 and 1000');
    }
    const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
    if (args?.sensitive_text !== undefined && typeof args.sensitive_text !== 'boolean') {
      throw new Error('sensitive_text must be a boolean');
    }
    if (args?.sensitive_text === true) {
      if (!selector || this.getTabId(args) === undefined) {
        throw new Error('Sensitive text requires an explicit selector and tabId');
      }
      if (!args.text || args.text === '[REDACTED]') {
        throw new Error('Sensitive text is unavailable; retrieve the authorized credential again');
      }
    }
    if (selector && selector.length > MAX_SELECTOR_LENGTH) {
      throw new Error(`selector is too long (max ${MAX_SELECTOR_LENGTH} characters)`);
    }
    if (args?.matchIndex !== undefined || args?.index !== undefined) {
      this.getMatchIndex(args);
    }
    if (args?.visibleOnly !== undefined && typeof args.visibleOnly !== 'boolean') {
      throw new Error('visibleOnly must be a boolean when provided');
    }
    if (args?.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
    const hasX = args?.x !== undefined;
    const hasY = args?.y !== undefined;
    if (hasX !== hasY) {
      throw new Error('x and y must be provided together');
    }
    if (hasX && (!Number.isFinite(Number(args.x)) || !Number.isFinite(Number(args.y)))) {
      throw new Error('x and y must be finite numbers');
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
      tabId: this.getTabId(args, context),
      browserProfileId: args?.browserProfileId,
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const resolvedTabId = this.getTabId(args, context) ?? ensured.tabId;
    const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
    const matchIndex = this.getMatchIndex(args);
    const visibleOnly = args?.visibleOnly !== false;

    const pressEnter = parseBooleanFlag(args?.submit_command) || parseBooleanFlag(args?.submit);
    const clearBehavior =
      parseBooleanFlag(args?.clear_before_type) || parseBooleanFlag(args?.clear)
        ? 'selectAllDelete'
        : 'none';
    let focusedBySelector: SelectorFocusResolution | undefined;
    let focusedAtCoordinates: { x: number; y: number } | undefined;
    if (selector) {
      const focusResult = await this.focusEditableFromSelector({
        sessionId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        selector,
        matchIndex,
        visibleOnly,
      });
      if (!focusResult.ok) {
        const result: CallToolResult = {
          content: [{ type: 'text', text: `Browser type failed: ${focusResult.error}` }],
          isError: true,
          _meta: {
            action: 'type_text',
            agentId,
            ...(resolvedTabId === undefined ? { windowId: resolvedWindowId } : {}),
            tabId: resolvedTabId,
            selector,
            matchIndex,
            visibleOnly,
          },
        };
        return { result, sessionId, skipAutomaticCapture: true };
      }
      focusedBySelector = focusResult.resolution;
    } else if (args?.x !== undefined && args?.y !== undefined) {
      const x = Number(args.x);
      const y = Number(args.y);
      const clickResult = await this.browserService.clickAtCoordinates(sessionId, x, y, {
        tabId: resolvedTabId,
      });
      if (clickResult?.success !== true) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Browser type failed: ${clickResult?.error || 'Failed to focus coordinates'}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'type_text',
            agentId,
            tabId: resolvedTabId,
            coordinates: { x, y },
          },
        };
        return { result, sessionId, skipAutomaticCapture: true };
      }
      focusedAtCoordinates = { x, y };
    }

    if (args.sensitive_text === true && focusedBySelector?.inputType !== 'password') {
      throw new Error('Sensitive text may only be entered into a password input');
    }

    let typeResult: any;
    const resolveResultTabId = (candidate: any): number | undefined =>
      typeof candidate?.tabId === 'number' && Number.isFinite(candidate.tabId)
        ? candidate.tabId
        : resolvedTabId;
    try {
      typeResult = await this.browserService.typeWithSpecialKeys(sessionId, text, {
        pressEnter,
        clearBehavior,
        tabId: resolvedTabId,
        abortSignal: context?.abortSignal,
        typingDelayMs: args.typingDelayMs,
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
          ...(resolveResultTabId(typeResult) === undefined ? { windowId: resolvedWindowId } : {}),
          tabId: resolveResultTabId(typeResult),
          textLength: text.length,
          ...(focusedBySelector
            ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
            : {}),
          ...(focusedAtCoordinates ? { coordinates: focusedAtCoordinates } : {}),
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }
    const actionTabId = resolveResultTabId(typeResult);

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
          ...(actionTabId === undefined ? { windowId: resolvedWindowId } : {}),
          tabId: actionTabId,
          textLength: text.length,
          ...(focusedBySelector
            ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
            : {}),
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
        ...(actionTabId === undefined ? { windowId: resolvedWindowId } : {}),
        tabId: actionTabId,
        textLength: text.length,
        typingMethod,
        ...(focusedBySelector
          ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
          : {}),
        ...(focusedAtCoordinates ? { coordinates: focusedAtCoordinates } : {}),
      },
    };

    const session = this.browserService.getSession(sessionId);
    return {
      result,
      sessionId,
      captureUrl: session?.page?.url() ?? undefined,
      skipAutomaticCapture: args?.skipPostActionPreview === true,
    };
  }
}
