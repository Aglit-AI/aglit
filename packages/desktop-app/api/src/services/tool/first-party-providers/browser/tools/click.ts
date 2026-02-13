import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type ClickType = 'left' | 'right' | 'double';

const CLICK_TYPES = new Set<ClickType>(['left', 'right', 'double']);
const MAX_SELECTOR_LENGTH = 1000;
const DEFAULT_MATCH_INDEX = 0;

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

interface SelectorResolution {
  x: number;
  y: number;
  selector: string;
  matchIndex: number;
  visibleOnly: boolean;
  totalMatched: number;
  candidateCount: number;
  tagName?: string;
  id?: string;
  className?: string;
  obstructed?: boolean;
}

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

  private buildSelectorResolutionScript(params: {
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
      const clampCoordinate = (value, min, max) => {
        if (!Number.isFinite(value)) return 0;
        if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return value;
        if (value < min) return min;
        if (value > max) return max;
        return value;
      };
      try {
        const allMatches = Array.from(document.querySelectorAll(params.selector));
        const candidates = params.visibleOnly ? allMatches.filter(isVisible) : allMatches;
        const index = Number.isInteger(params.matchIndex) ? params.matchIndex : 0;
        const target = candidates[index];
        if (!target) {
          return {
            ok: false,
            error: 'No matching element found for selector',
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        try {
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ block: 'center', inline: 'center' });
          }
        } catch {
          // Ignore scroll failures.
        }

        const rect = target.getBoundingClientRect();
        if (
          !rect ||
          !Number.isFinite(rect.left) ||
          !Number.isFinite(rect.top) ||
          !Number.isFinite(rect.width) ||
          !Number.isFinite(rect.height) ||
          rect.width <= 0 ||
          rect.height <= 0
        ) {
          return {
            ok: false,
            error: 'Target element has no clickable bounds',
            totalMatched: allMatches.length,
            candidateCount: candidates.length,
          };
        }

        const viewportWidth =
          Number(window.innerWidth) ||
          Number(document.documentElement?.clientWidth) ||
          0;
        const viewportHeight =
          Number(window.innerHeight) ||
          Number(document.documentElement?.clientHeight) ||
          0;

        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const maxX = viewportWidth > 0 ? viewportWidth - 1 : centerX;
        const maxY = viewportHeight > 0 ? viewportHeight - 1 : centerY;
        const x = clampCoordinate(centerX, 0, maxX);
        const y = clampCoordinate(centerY, 0, maxY);

        const topElement = document.elementFromPoint(x, y);
        const obstructed =
          !!topElement &&
          topElement !== target &&
          !target.contains(topElement) &&
          !topElement.contains(target);

        return {
          ok: true,
          x,
          y,
          selector: params.selector,
          matchIndex: index,
          visibleOnly: params.visibleOnly,
          totalMatched: allMatches.length,
          candidateCount: candidates.length,
          tagName: (target.tagName || '').toLowerCase(),
          id: target.id || '',
          className: typeof target.className === 'string' ? target.className : '',
          obstructed,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })()`;
  }

  private async resolveCoordinatesFromSelector(options: {
    windowId: string;
    tabId?: number;
    selector: string;
    matchIndex: number;
    visibleOnly: boolean;
  }): Promise<{ ok: true; resolution: SelectorResolution } | { ok: false; error: string }> {
    const script = this.buildSelectorResolutionScript({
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
        error: jsResult.error || 'Failed to resolve selector coordinates',
      };
    }

    const payload = (jsResult.returnValue || {}) as Record<string, unknown>;
    if (payload.ok !== true) {
      return {
        ok: false,
        error:
          typeof payload.error === 'string' && payload.error.trim().length > 0
            ? payload.error
            : 'No matching element found for selector',
      };
    }

    const x = typeof payload.x === 'number' && Number.isFinite(payload.x) ? payload.x : undefined;
    const y = typeof payload.y === 'number' && Number.isFinite(payload.y) ? payload.y : undefined;
    if (x === undefined || y === undefined) {
      return { ok: false, error: 'Selector resolution did not return valid coordinates' };
    }

    return {
      ok: true,
      resolution: {
        x,
        y,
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
        id: typeof payload.id === 'string' ? payload.id : undefined,
        className: typeof payload.className === 'string' ? payload.className : undefined,
        obstructed: typeof payload.obstructed === 'boolean' ? payload.obstructed : undefined,
      },
    };
  }

  validateArgs(args: any): void {
    const hasX = typeof args?.x === 'number' && Number.isFinite(args.x);
    const hasY = typeof args?.y === 'number' && Number.isFinite(args.y);
    const hasCoordinates = hasX && hasY;
    const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
    if (hasX !== hasY) {
      throw new Error('x and y must both be provided as numbers');
    }
    if (!hasCoordinates && !selector) {
      throw new Error('Either x and y coordinates or selector is required');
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
    const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
    const hasCoordinates =
      typeof args?.x === 'number' &&
      Number.isFinite(args.x) &&
      typeof args?.y === 'number' &&
      Number.isFinite(args.y);
    let selectorResolution: SelectorResolution | undefined;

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
    let x = hasCoordinates ? Math.round(args.x) : 0;
    let y = hasCoordinates ? Math.round(args.y) : 0;

    if (!hasCoordinates) {
      const matchIndex = this.getMatchIndex(args);
      const visibleOnly = args?.visibleOnly !== false;
      const resolved = await this.resolveCoordinatesFromSelector({
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        selector,
        matchIndex,
        visibleOnly,
      });
      if (!resolved.ok) {
        const result: CallToolResult = {
          content: [{ type: 'text', text: `Browser click failed: ${resolved.error}` }],
          isError: true,
          _meta: {
            action: 'click',
            agentId,
            windowId: resolvedWindowId,
            tabId: resolvedTabId,
            clickType,
            selector,
            matchIndex,
            visibleOnly,
          },
        };
        return { result, sessionId, skipAutomaticCapture: true };
      }
      selectorResolution = resolved.resolution;
      x = Math.round(resolved.resolution.x);
      y = Math.round(resolved.resolution.y);
    }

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
          ...(selectorResolution ? { selector: selectorResolution.selector } : {}),
          ...(selectorResolution !== undefined
            ? { matchIndex: selectorResolution.matchIndex, selectorResolution }
            : {}),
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
          ...(selectorResolution ? { selector: selectorResolution.selector } : {}),
          ...(selectorResolution !== undefined
            ? { matchIndex: selectorResolution.matchIndex, selectorResolution }
            : {}),
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: selectorResolution
            ? `🖱️ Clicked selector \`${selectorResolution.selector}\` at (${x}, ${y})`
            : `🖱️ Clicked at (${x}, ${y})`,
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
        ...(selectorResolution ? { selector: selectorResolution.selector } : {}),
        ...(selectorResolution !== undefined
          ? { matchIndex: selectorResolution.matchIndex, selectorResolution }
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
