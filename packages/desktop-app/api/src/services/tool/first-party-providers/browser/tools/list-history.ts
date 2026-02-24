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
    return 'p1_browser_list_history';
  }

  get name(): string {
    return 'p1_browser_list_history';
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
    const requestedLimit =
      typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.floor(args.limit)
        : typeof args.limit === 'string' && args.limit.trim().length > 0
          ? Math.floor(Number(args.limit))
          : 20;
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(200, requestedLimit))
      : 20;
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
    const filteredSessions = activeOnly ? allSessions.filter(session => session.isActive) : allSessions;
    const sessions = filteredSessions.slice(0, limit);

    const summary =
      sessions.length === 0
        ? 'No matching browser history sessions found.'
        : sessions
            .map((session, index) => {
              const status = session.isActive ? 'active' : session.status || 'ended';
              const url = typeof session.currentUrl === 'string' ? session.currentUrl : '';
              const createdAt = typeof session.createdAt === 'string' ? session.createdAt : '';
              return `${index + 1}. [${status}] ${createdAt} ${url}`;
            })
            .join('\n');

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
        activeOnly,
        sessions,
      },
    };

    return {
      result,
      skipAutomaticCapture: true,
    };
  }
}
