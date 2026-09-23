import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  BrowserConsoleLogSnapshot,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const LEVEL_SYMBOLS: Record<string, string> = {
  error: '🛑',
  err: '🛑',
  warning: '⚠️',
  warn: '⚠️',
  info: 'ℹ️',
  log: '📝',
  debug: '🐞',
  trace: '🔍',
};

function resolveWebsiteHost(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  try {
    return new URL(value).host || undefined;
  } catch {
    return undefined;
  }
}

function resolveWebsiteAppIcon(value: string | undefined): string | undefined {
  const host = resolveWebsiteHost(value);
  if (!host) {
    return undefined;
  }
  return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${host}`)}`;
}

@singleton()
export class ViewBrowserLogsTool extends BaseBrowserTool {
  public readonly browserStreamLabel = 'Developer Console';

  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_view_logs';
  }

  get name(): string {
    return 'p1_browser_view_logs';
  }

  get shortDescription(): string {
    return 'Paginated browser console viewer';
  }

  get categories(): string[] {
    return ['Browser', 'Diagnostics', 'Debugging'];
  }

  get providerId(): string {
    return 'browser';
  }

  validateArgs(args: Record<string, any>): void {
    if (args.page !== undefined) {
      const page = Number(args.page);
      if (!Number.isFinite(page) || page < 1) {
        throw new Error('page must be a positive integer (1 or higher).');
      }
    }

    if (args.pageSize !== undefined) {
      const size = Number(args.pageSize);
      if (!Number.isFinite(size) || size < 5 || size > 200) {
        throw new Error('pageSize must be between 5 and 200.');
      }
    }

    if (args.levels !== undefined && !Array.isArray(args.levels)) {
      throw new Error('levels must be an array of strings when provided.');
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let agentId: string;
    let resolvedSessionId: string | undefined;
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const normalizeTabId = (value: unknown): number | undefined => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.trunc(value);
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^\d+$/.test(trimmed)) {
          return Number(trimmed);
        }
      }
      return undefined;
    };

    const requestedTabId = normalizeTabId(args.tabId);
    let ensuredExtensionSessionId: string | undefined;

    try {
      agentId = this.resolveAgentId(args, context);
      if (typeof requestedTabId === 'number' && context?.sessionId) {
        const ensured = await this.browserService.ensureSessionForAgent({
          sessionId: context.sessionId,
          agentId,
          windowId,
          tabId: requestedTabId,
          browserProfileId: args.browserProfileId,
          suppressControlIndicator:
            context.suppressControlIndicator === true || context.isRemoteSession === true,
        });
        if (
          ensured.sessionId &&
          ensured.tabId === requestedTabId &&
          this.browserService.isExtensionSession(ensured.sessionId, agentId, ensured.windowId)
        ) {
          ensuredExtensionSessionId = ensured.sessionId;
        }
      }
      const session = this.getSessionForAgent(agentId, windowId, context);
      resolvedSessionId =
        session?.sessionId ??
        ensuredExtensionSessionId ??
        (requestedTabId === undefined
          ? this.browserService.resolveSessionIdForAgent(agentId, context?.sessionId, windowId)
          : undefined);
      if (!resolvedSessionId) {
        throw new Error(
          `No active browser session is available for console inspection (windowId "${windowId}"). Start a session with \`p1_browser\` and \`action: "navigate"\` first.`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: this.buildErrorResult(message, {
          agentId: args.agentId || context?.agentId,
          windowId,
        }),
        skipAutomaticCapture: true,
      };
    }

    const pages = await this.browserService.getAllPages(resolvedSessionId);
    if (typeof requestedTabId === 'number' && !pages.some(page => page.tabId === requestedTabId)) {
      return {
        result: this.buildErrorResult(`Requested browser tab ${requestedTabId} is unavailable.`, {
          agentId,
          windowId,
        }),
        skipAutomaticCapture: true,
      };
    }

    const isOSASession = this.browserService.isOSASession(resolvedSessionId, agentId, windowId);

    const isExtensionSession = this.browserService.isExtensionSession(
      resolvedSessionId,
      agentId,
      windowId
    );

    if (!isOSASession && !isExtensionSession && args.forceOpenConsole !== false) {
      await this.browserService.ensureDeveloperConsoleVisible(resolvedSessionId, {
        agentId,
        force: true,
        waitMs: 450,
      });
    }

    const levelFilters = Array.isArray(args.levels)
      ? args.levels.filter((value: unknown) => typeof value === 'string')
      : undefined;

    const snapshot = await this.browserService.getConsoleLogSnapshot(resolvedSessionId, {
      agentId,
      page: args.page,
      pageSize: args.pageSize,
      levels: levelFilters,
      search: args.search,
      includeArguments: Boolean(args.includeArguments),
    });

    const activePage =
      (typeof requestedTabId === 'number'
        ? pages.find(page => page.tabId === requestedTabId)
        : undefined) ??
      pages.find(page => page.isActive) ??
      pages[0];

    const markdown = this.renderLogsMarkdown(snapshot, Boolean(args.includeArguments));

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: markdown,
        },
      ],
      isError: false,
      _meta: {
        windowId,
        sessionId: resolvedSessionId,
        ...(typeof activePage?.tabId === 'number' ? { tabId: activePage.tabId } : {}),
        ...(typeof activePage?.url === 'string' && activePage.url.trim().length > 0
          ? { url: activePage.url.trim() }
          : {}),
        ...(resolveWebsiteHost(activePage?.url)
          ? { website: resolveWebsiteHost(activePage?.url) }
          : {}),
        ...(typeof activePage?.title === 'string' && activePage.title.trim().length > 0
          ? {
              title: activePage.title.trim(),
              tabName: activePage.title.trim(),
            }
          : {}),
        ...(resolveWebsiteAppIcon(activePage?.url)
          ? { appIcon: resolveWebsiteAppIcon(activePage?.url) }
          : {}),
        pagination: {
          page: snapshot.page,
          pageSize: snapshot.pageSize,
          total: snapshot.total,
          totalPages: snapshot.totalPages,
          hasMore: snapshot.hasMore,
        },
        countsByLevel: snapshot.countsByLevel,
        consoleLogFile: snapshot.file,
        filters: snapshot.filters,
        browserStreamLabel: this.browserStreamLabel,
        consoleLogSnapshot: snapshot,
      },
    };

    return {
      result,
      sessionId: resolvedSessionId,
      skipAutomaticCapture: true,
    };
  }

  private buildErrorResult(
    message: string,
    meta: { windowId: string } & Record<string, unknown>
  ): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: `❌ ${message}`,
        },
      ],
      isError: true,
      _meta: meta,
    };
  }

  private renderLogsMarkdown(
    snapshot: BrowserConsoleLogSnapshot,
    includeArguments: boolean
  ): string {
    const { entries, countsByLevel, file } = snapshot;
    const levelSummary = this.formatLevelSummary(countsByLevel);
    const filePath =
      file.assetPath || file.sharedPath || (file.hostPath ? `\`${file.hostPath}\`` : 'Unavailable');

    const headerLines = [
      '🛠️ **Browser Console Logs**',
      '',
      `- Session: \`${snapshot.sessionId}\``,
      `- Showing ${entries.length} of ${snapshot.total} entries (page ${snapshot.page}/${snapshot.totalPages})${
        snapshot.hasMore ? ' — use `page` to paginate.' : ''
      }`,
      `- Levels: ${levelSummary}`,
      `- Search: ${snapshot.filters.search ? `\`${snapshot.filters.search}\`` : '—'}`,
      `- Full log file: ${filePath}`,
    ];

    const entryLines =
      entries.length > 0
        ? entries
            .map((entry, index) => this.formatLogEntry(entry, index, includeArguments))
            .join('\n\n')
        : '_No console logs captured for this session yet._';

    return `${headerLines.join('\n')}\n\n${entryLines}`;
  }

  private formatLevelSummary(countsByLevel: Record<string, number>): string {
    const sorted = Object.entries(countsByLevel)
      .sort((a, b) => b[1] - a[1])
      .filter(([, count]) => count > 0);

    if (sorted.length === 0) {
      return 'no logs recorded yet';
    }

    return sorted
      .map(([level, count]) => {
        const symbol = LEVEL_SYMBOLS[level] || '•';
        return `${symbol} ${level.toUpperCase()}: ${count}`;
      })
      .join(' · ');
  }

  private formatLogEntry(
    entry: BrowserConsoleLogSnapshot['entries'][number],
    index: number,
    includeArguments: boolean
  ): string {
    const levelKey = (entry.level || 'log').toLowerCase();
    const symbol = LEVEL_SYMBOLS[levelKey] || '•';
    const title = `${symbol} **${entry.level?.toUpperCase() || 'LOG'}** — ${
      entry.message?.trim().length ? entry.message.trim() : '_no message_'
    }`;

    const detailLines = [`  - Time: ${entry.timestamp}`, `  - Index: ${entry.index}`];

    if (entry.location) {
      detailLines.push(`  - Location: ${entry.location}`);
    }

    if (includeArguments && entry.arguments && entry.arguments.length > 0) {
      const argumentPreview =
        entry.arguments.length > 3
          ? `${entry.arguments.slice(0, 3).join(' | ')} … (+${entry.arguments.length - 3} more)`
          : entry.arguments.join(' | ');
      detailLines.push(`  - Arguments: ${argumentPreview}`);
    }

    return `${index + 1}. ${title}\n${detailLines.join('\n')}`;
  }
}
