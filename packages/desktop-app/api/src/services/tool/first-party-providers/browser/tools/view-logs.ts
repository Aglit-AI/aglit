import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserConsoleLogSnapshot, BrowserService } from '../../../../core/browser/browser-automation-service';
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

  get displayName(): string {
    return 'View Browser Console';
  }

  get description(): string {
    return 'Review browser console output with pagination and stream the live developer console window. Ideal for triaging JavaScript errors, warnings, and debug statements without leaving the chat.';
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

  get autoExecute(): boolean {
    return true; // Read-only diagnostic tool
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description:
            'Existing browser session to inspect (defaults to the active session for the agent).',
        },
        page: {
          type: 'number',
          description: 'Page number (1-indexed) to display.',
          default: 1,
        },
        pageSize: {
          type: 'number',
          description: 'Number of log entries per page (between 5 and 200).',
          default: 25,
        },
        levels: {
          type: 'array',
          description:
            'Optional list of console levels to include (e.g., ["error","warn","info"]). Leave empty to show all levels.',
          items: {
            type: 'string',
          },
        },
        search: {
          type: 'string',
          description:
            'Optional case-insensitive search term applied to message text, arguments, and source location.',
        },
        includeArguments: {
          type: 'boolean',
          description:
            'Include serialized console arguments in the response (may increase output size).',
          default: false,
        },
        forceOpenConsole: {
          type: 'boolean',
          description:
            'Toggle the developer console before streaming to guarantee the panel is visible. Disable if the console is already docked.',
          default: true,
        },
      },
    };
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
    const windowId = this.getBrowserId(args, context);

    try {
      agentId = this.resolveAgentId(args, context);
      const session = this.getSessionForAgent(agentId, windowId, context);
      resolvedSessionId =
        session?.sessionId ??
        this.browserService.resolveSessionIdForAgent(agentId, context?.sessionId, windowId);
      if (!resolvedSessionId) {
        throw new Error(
          `No active browser session is available for console inspection (windowId "${windowId}"). Start a session with \`p1_browser_navigate\` first.`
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

    const isOSASession = this.browserService.isOSASession(resolvedSessionId, agentId, windowId);

    if (!isOSASession && args.forceOpenConsole !== false) {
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
