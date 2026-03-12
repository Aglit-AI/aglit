import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

@singleton()
export class ListHistoryTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser';
  }

  get name(): string {
    return 'p1_browser';
  }

  get shortDescription(): string {
    return 'List browser profile session history';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(_args: any): void {
    // Optional args only.
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const parseDomain = (value: unknown): string | undefined => {
      if (typeof value !== 'string' || value.trim().length === 0) {
        return undefined;
      }
      try {
        const parsed = new URL(value);
        return parsed.hostname || undefined;
      } catch {
        return undefined;
      }
    };

    const requestedLimit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.floor(args.limit)
        : typeof args.limit === 'string' && args.limit.trim().length > 0
          ? Math.floor(Number(args.limit))
          : 20;
    const requestedPage =
      typeof args.page === 'number' && Number.isFinite(args.page)
        ? Math.floor(args.page)
        : typeof args.page === 'string' && args.page.trim().length > 0
          ? Math.floor(Number(args.page))
          : 1;
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(200, requestedLimit)) : 20;
    const page = Number.isFinite(requestedPage) ? Math.max(1, requestedPage) : 1;
    const offset = (page - 1) * limit;
    const activeOnly = args.activeOnly === true;

    const providedProfileId =
      typeof args.browserProfileId === 'string' && args.browserProfileId.trim().length > 0
        ? args.browserProfileId.trim()
        : undefined;

    let resolvedProfileId = providedProfileId;
    if (!resolvedProfileId) {
      const sessionResolution = this.resolveSession(args, context, { required: false });
      const sessionProfileId = sessionResolution.session?.browserProfileId;
      if (typeof sessionProfileId === 'string' && sessionProfileId.trim().length > 0) {
        resolvedProfileId = sessionProfileId.trim();
      }
    }

    if (!resolvedProfileId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'No browser profile found. Provide `browserProfileId` or run navigate with a profile first.',
          },
        ],
        isError: true,
        _meta: {
          action: 'list_history',
          agentId: args.agentId || context?.agentId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const allSessions = await this.browserService.getSessionsForProfile(resolvedProfileId);
    const filteredSessions = activeOnly
      ? allSessions.filter(session => session.isActive)
      : allSessions;
    const sessions = filteredSessions.slice(offset, offset + limit).map(session => {
      const currentUrl = typeof session.currentUrl === 'string' ? session.currentUrl : '';
      const currentTitle = typeof session.currentTitle === 'string' ? session.currentTitle : '';
      return {
        ...session,
        domain: parseDomain(currentUrl),
        currentTitle,
      };
    });

    const summary =
      sessions.length === 0
        ? 'No matching browser history sessions found.'
        : sessions
            .map((session, index) => {
              const status = session.isActive ? 'active' : session.status || 'ended';
              const url = typeof session.currentUrl === 'string' ? session.currentUrl : '';
              const domain = typeof session.domain === 'string' ? session.domain : 'unknown-domain';
              const title =
                typeof session.currentTitle === 'string' && session.currentTitle.trim().length > 0
                  ? session.currentTitle.trim()
                  : 'Untitled';
              const createdAt = typeof session.createdAt === 'string' ? session.createdAt : '';
              return `${offset + index + 1}. [${status}] ${createdAt} ${domain} | ${title} | ${url}`;
            })
            .join('\n');
    const uniqueDomains = Array.from(
      new Map(
        sessions
          .filter(session => typeof session.domain === 'string' && session.domain.length > 0)
          .map(session => [
            String(session.domain),
            {
              domain: String(session.domain),
              latestTitle:
                typeof session.currentTitle === 'string' ? session.currentTitle : undefined,
              latestUrl: typeof session.currentUrl === 'string' ? session.currentUrl : undefined,
            },
          ])
      ).values()
    );

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Browser history for profile ${resolvedProfileId}\n\n${summary}`,
        },
      ],
      isError: false,
      _meta: {
        action: 'list_history',
        browserProfileId: resolvedProfileId,
        totalResults: filteredSessions.length,
        returnedResults: sessions.length,
        page,
        limit,
        offset,
        activeOnly,
        uniqueDomains,
        sessions,
      },
    };

    return {
      result,
      skipAutomaticCapture: true,
    };
  }
}
