import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { INPUT_ELEMENT_SELECTORS } from '../constants';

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

type EditableRevealAttempt = {
  triggered: boolean;
  method: 'ui-trigger-click' | 'shortcut' | 'none';
  details?: string;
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
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        try {
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ block: 'center', inline: 'center' });
            target.focus({ preventScroll: true });
            target.click();
            target.focus({ preventScroll: true });
          }
        } catch {
          // Ignore focus/click failures and validate via activeElement below.
        }

        const active = document.activeElement;
        const focused =
          !!active &&
          (active === target || (target instanceof HTMLElement && target.contains(active)));
        if (!focused) {
          return {
            ok: false,
            error: 'Failed to focus editable element for selector',
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        return {
          ok: true,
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
    const jsResult = await this.browserService.executeJavaScript(options.windowId, script, {
      tabId: options.tabId,
    });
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

  private isLikelyGlobalOrNonQueryInput(resolution: SelectorFocusResolution): boolean {
    return (resolution.inputType || '').toLowerCase() === 'search';
  }

  private async focusAutoEditableTarget(options: {
    windowId: string;
    tabId?: number;
    selector: string;
    visibleOnly: boolean;
  }): Promise<{ ok: true; resolution: SelectorFocusResolution } | { ok: false; error: string }> {
    const visitedGlobalControls: SelectorFocusResolution[] = [];
    const maxCandidatesToTry = 8;

    for (let matchIndex = 0; matchIndex < maxCandidatesToTry; matchIndex += 1) {
      const focusResult = await this.focusEditableFromSelector({
        windowId: options.windowId,
        tabId: options.tabId,
        selector: options.selector,
        matchIndex,
        visibleOnly: options.visibleOnly,
      });

      if (!focusResult.ok) {
        if (matchIndex === 0) return focusResult;
        break;
      }

      if (!this.isLikelyGlobalOrNonQueryInput(focusResult.resolution)) {
        return focusResult;
      }

      visitedGlobalControls.push(focusResult.resolution);
      const totalCandidates = Math.max(
        focusResult.resolution.candidateCount,
        focusResult.resolution.totalMatched
      );
      if (totalCandidates > 0 && matchIndex + 1 >= totalCandidates) break;
    }

    if (visitedGlobalControls.length > 0) {
      const first = visitedGlobalControls[0];
      return {
        ok: false,
        error:
          `Auto-focus found only global/search/date inputs (first candidate: ` +
          `${first.tagName || 'element'} ${first.className ? `class="${first.className}"` : ''}). ` +
          `Provide selector to target the intended editor input.`,
      };
    }

    return { ok: false, error: 'No editable element found for selector' };
  }

  private isMissingActiveEditableError(message: string | undefined): boolean {
    if (!message) return false;
    const normalized = message.toLowerCase();
    return (
      normalized.includes('no active element') ||
      normalized.includes('active element is not editable')
    );
  }

  private buildRevealEditableScript(): string {
    return `(() => {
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
      const triggerKeywords = ['search', 'find', 'compose', 'message', 'chat', 'ask', 'prompt', 'new'];
      const scoreTrigger = (el) => {
        try {
          const text = [
            el.getAttribute('aria-label') || '',
            el.getAttribute('title') || '',
            el.getAttribute('placeholder') || '',
            el.textContent || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!text) return 0;
          let score = 0;
          for (const keyword of triggerKeywords) {
            if (text.includes(keyword)) score += 1;
          }
          return score;
        } catch {
          return 0;
        }
      };
      const candidates = Array.from(
        document.querySelectorAll('button, [role="button"], a, [aria-controls], [data-testid]')
      )
        .filter(isVisible)
        .map(el => ({ el, score: scoreTrigger(el) }))
        .filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      for (const candidate of candidates) {
        try {
          candidate.el.scrollIntoView({ block: 'center', inline: 'center' });
          candidate.el.click();
        } catch {
          // best effort
        }
      }

      if (candidates.length > 0) {
        return { ok: true, triggered: true, clicked: candidates.length };
      }
      return { ok: true, triggered: false, clicked: 0 };
    })()`;
  }

  private async attemptRevealEditableSurface(options: {
    sessionId: string;
    windowId: string;
    tabId?: number;
    abortSignal?: AbortSignal;
  }): Promise<EditableRevealAttempt> {
    const revealResult = await this.browserService.executeJavaScript(
      options.windowId,
      this.buildRevealEditableScript(),
      { tabId: options.tabId }
    );
    if (revealResult.success) {
      const payload = (revealResult.returnValue || {}) as Record<string, unknown>;
      if (payload.ok === true && payload.triggered === true) {
        return {
          triggered: true,
          method: 'ui-trigger-click',
          details:
            typeof payload.clicked === 'number'
              ? `clicked ${payload.clicked} candidate trigger(s)`
              : 'clicked candidate trigger',
        };
      }
    }

    const shortcutCandidates =
      process.platform === 'darwin' ? ['Meta+K', 'Control+K', '/'] : ['Control+K', 'Meta+K', '/'];

    for (const shortcut of shortcutCandidates) {
      try {
        const shortcutResult = await this.browserService.typeWithSpecialKeys(
          options.sessionId,
          '',
          {
            specialKeys: [shortcut],
            tabId: options.tabId,
            abortSignal: options.abortSignal,
          }
        );
        if (shortcutResult?.success !== false) {
          return {
            triggered: true,
            method: 'shortcut',
            details: `sent shortcut ${shortcut}`,
          };
        }
      } catch {
        // Continue trying additional shortcuts.
      }
    }

    return { triggered: false, method: 'none' };
  }

  validateArgs(args: any): void {
    if (typeof args?.text !== 'string') {
      throw new Error('text is required and must be a string');
    }
    const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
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

    if (selector) {
      const focusResult = await this.focusEditableFromSelector({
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
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      let recoveredByAutoFocus = false;
      let revealAttempt: EditableRevealAttempt | undefined;

      if (!selector && this.isMissingActiveEditableError(message)) {
        const autoFocusSelector = INPUT_ELEMENT_SELECTORS.join(', ');
        const focusResult = await this.focusAutoEditableTarget({
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          selector: autoFocusSelector,
          visibleOnly: true,
        });

        let finalFocusResult = focusResult;
        if (!finalFocusResult.ok) {
          revealAttempt = await this.attemptRevealEditableSurface({
            sessionId,
            windowId: resolvedWindowId,
            tabId: resolvedTabId,
            abortSignal: context?.abortSignal,
          });
          if (revealAttempt.triggered) {
            finalFocusResult = await this.focusAutoEditableTarget({
              windowId: resolvedWindowId,
              tabId: resolvedTabId,
              selector: autoFocusSelector,
              visibleOnly: true,
            });
          }
        }

        if (finalFocusResult.ok) {
          focusedBySelector = finalFocusResult.resolution;
          try {
            typeResult = await this.browserService.typeWithSpecialKeys(sessionId, text, {
              pressEnter,
              clearBehavior,
              tabId: resolvedTabId,
              abortSignal: context?.abortSignal,
            });
            recoveredByAutoFocus = typeResult?.success !== false;
          } catch {
            recoveredByAutoFocus = false;
          }
        }
      }

      if (recoveredByAutoFocus) {
        const typingMethod =
          typeof typeResult?.typingMethod === 'string' && typeResult.typingMethod.trim().length > 0
            ? typeResult.typingMethod.trim()
            : 'unknown';
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `⌨️ Typed ${text.length} character${text.length === 1 ? '' : 's'} (${typingMethod}, auto-focused target)`,
            },
          ],
          isError: false,
          _meta: {
            action: 'type_text',
            agentId,
            ...(resolveResultTabId(typeResult) === undefined ? { windowId: resolvedWindowId } : {}),
            tabId: resolveResultTabId(typeResult),
            text,
            typingMethod,
            recoveredByAutoFocus: true,
            ...(focusedBySelector
              ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
              : {}),
            ...(revealAttempt?.triggered
              ? {
                  revealMethod: revealAttempt.method,
                  revealDetails: revealAttempt.details || '',
                }
              : {}),
          },
        };
        const session = this.browserService.getSession(sessionId);
        return {
          result,
          sessionId,
          captureUrl: session?.page?.url() ?? undefined,
        };
      }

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
          text,
          ...(focusedBySelector
            ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
            : {}),
          ...(revealAttempt?.triggered
            ? {
                revealMethod: revealAttempt.method,
                revealDetails: revealAttempt.details || '',
              }
            : {}),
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
          text,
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
        text,
        typingMethod,
        ...(focusedBySelector
          ? { selector: focusedBySelector.selector, selectorResolution: focusedBySelector }
          : {}),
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
