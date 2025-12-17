import { CallToolResult, EntityMemory } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  type BrowserSecurityOptions,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import * as websiteMemoryService from '../../../../memory/website-memory-service';
import {
  getBrowserBundleId,
  type SupportedBrowserType,
} from '../../../../core/browser/desktop-automation-browser-provider';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
/**
 * Navigate tool - navigates to a URL and captures page data
 */
@singleton()
export class NavigateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate';
  }

  get name(): string {
    return 'p1_browser_navigate';
  }

  get displayName(): string {
    return 'Navigate to URL';
  }

  get description(): string {
    return [
      "Navigate to a URL and capture page data. Creates a new browser session if one doesn't exist. This forks the browser profile and storage it has. If the user needs to persist a login, hint to the user to open the browser profile under the security tab and have the user login.",
      '',
      'This tool automatically captures:',
      '- Complete Playwright trace (network traffic, console logs, DOM snapshots, user actions)',
      '- Page HTML and metadata',
      '',
      'The response includes paths to captured data:',
      '- capturePath: Directory containing all capture files',
      '- consoleLogsPath: Browser console output (JSON file)',
      '- traceZipPath: Complete Playwright trace ZIP (when available)',
      'IMPORTANT: To extract network requests or other data from the page:',
      '1. Look for `trace-*.zip` files in the capturePath directory',
      '2. Use terminal commands to extract data: `unzip -p trace-*.zip trace.network | jq \' .events[] | select(.method == \\"GET\\") \'`',
      '3. The trace ZIP contains: network requests/responses, console logs, DOM snapshots, screenshots, and user action timeline',
      '4. This is more reliable than using execute_javascript to scrape the rendered page.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Navigate to websites and collect traces';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false; // Requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. When omitted, a new windowId is generated automatically. Reuse the returned windowId to keep working with the same browser session.',
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to',
        },
        browserType: {
          type: 'string',
          enum: ['chrome', 'safari', 'firefox', 'edge'],
          description:
            "Optional browser to use. Defaults to Chrome. Only applies when creating a new browser session (no existing windowId). Options: 'chrome' (Google Chrome), 'safari' (Safari), 'firefox' (Firefox), 'edge' (Microsoft Edge).",
        },
        displayNumber: {
          type: 'number',
          description:
            'Which display/screen to open the browser on (0 = primary, 1 = secondary, etc.)',
          default: 0,
        },
        initialCookies: {
          type: 'array',
          description:
            'Optional cookies to pre-load before navigation (useful for bypassing MFA or CAPTCHA challenges). Each cookie must include at least a name, value, and either a domain or URL.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
              domain: { type: 'string' },
              path: { type: 'string' },
              url: { type: 'string' },
              expires: { type: 'number' },
              httpOnly: { type: 'boolean' },
              secure: { type: 'boolean' },
              sameSite: {
                type: 'string',
                enum: ['Strict', 'Lax', 'None'],
              },
            },
            required: ['name', 'value'],
          },
        },
      },
      required: ['url'],
    };
  }

  validateArgs(args: any): void {
    if (!args.url) {
      throw new Error('url parameter is required');
    }

    try {
      void new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required for browser session management',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const windowId =
      typeof args.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args.windowId === 'number'
          ? String(args.windowId)
          : context?.windowId && context.windowId.trim().length > 0
            ? context.windowId.trim()
            : undefined;
    const contextSessionId = context?.sessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      windowId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    const timeoutCap = BrowserService.DEFAULT_NAVIGATION_TIMEOUT_MS;
    const timeoutMs =
      typeof args.timeout_ms === 'number'
        ? Math.max(1000, Math.min(args.timeout_ms, timeoutCap))
        : timeoutCap;

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'chrome',
      forkProfile: true,
      initialCookies: Array.isArray(args.initialCookies) ? args.initialCookies : undefined,
      browserType: args.browserType, // Pass through for desktop automation
    };

    try {
      const navigationResult = await this.browserService.navigateToUrl(
        sessionId,
        windowId,
        args.url,
        navigationOptions,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ??
          'Navigation failed. Please verify the URL or try again with a new session.';
        console.error(`❌ [Navigate] Navigation error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate',
            sessionId,
            windowId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedSessionId = navigationResult.sessionId || sessionId;
      const resolvedBrowserId =
        typeof navigationResult.windowId === 'string' && navigationResult.windowId.trim().length > 0
          ? navigationResult.windowId.trim()
          : windowId;

      // If we reused an existing window, avoid forcing focus/activation
      const usedExistingWindow = Boolean(windowId);
      if (usedExistingWindow && navigationResult.success && navigationResult.windowId) {
        // No-op hook: kept for future use if we need to track backgrounded sessions.
      }
      if (context && resolvedBrowserId) {
        (context as ToolExecutionContext).windowId = resolvedBrowserId;
      }
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(resolvedSessionId, {
          url: navigationResult.url,
          title: navigationResult.title,
          agentId,
          windowId: resolvedBrowserId,
        });

      const metadataRecord = metadata as unknown as Record<string, unknown>;
      if (resolvedBrowserId) {
        metadataRecord.windowId = resolvedBrowserId;
      }

      const stats = metadata.sessionStats;
      const consoleErrorCount =
        metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
          .length || 0;

      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }

      const reasonText = extractReasonFromArgs(args, '') || null;

      const summary = this.buildBrowserActionSummary({
        actionLabel: 'Navigate',
        windowId: resolvedBrowserId,
        metadata,
        url: navigationResult.url,
        title: navigationResult.title,
        metadataPreview,
        reasonText,
        detailLines: [
          `Console logs captured: ${stats.consoleLogs}`,
          `Console errors observed: ${consoleErrorCount}`,
        ],
      });

      const summaryMessage = summary.message;

      const resolveSharedPath = (...candidates: (string | undefined | null)[]) => {
        for (const candidate of candidates) {
          if (typeof candidate !== 'string') {
            continue;
          }
          const trimmed = candidate.trim();
          if (!trimmed) {
            continue;
          }
          if (trimmed.startsWith('~/.aglit-ai')) {
            return trimmed;
          }
          const shared = this.browserService.toSharedPath(trimmed);
          if (shared) {
            return shared;
          }
        }
        return undefined;
      };

      const capturePaths = metadata.paths?.capture;
      const sessionPaths = metadata.paths?.session;

      const capturePath =
        summary.resources.capture ||
        resolveSharedPath(
          (metadata.capturePath as string | undefined) ?? undefined,
          capturePaths?.capturePath,
          sessionPaths?.sessionPath
        );

      const traceZipPath =
        summary.resources.trace ||
        resolveSharedPath(
          (metadata.traceZipPath as string | undefined) ?? undefined,
          capturePaths?.traceZipPath
        );

      const consoleLogsPath =
        summary.resources.consoleLogs ||
        resolveSharedPath(
          capturePaths?.consoleLogsPath,
          metadata.consoleLogsPath,
          sessionPaths?.consoleLogsPath
        );

      const networkRequestsPath =
        summary.resources.networkRequests ||
        resolveSharedPath(
          capturePaths?.networkRequestsPath,
          metadata.networkRequestsPath,
          sessionPaths?.networkRequestsPath
        );

      const artifactLines = [
        `• capturePath: ${capturePath ?? 'Unavailable (capture not recorded)'}`,
        `• traceZipPath: ${traceZipPath ?? 'Unavailable (trace not captured)'}`,
        `• consoleLogsPath: ${consoleLogsPath ?? 'Unavailable (console logs not captured)'}`,
        `• networkRequestsPath: ${networkRequestsPath ?? 'Unavailable (network logs unavailable)'}`,
      ];
      const artifactText = ['**Captured Artifacts**', ...artifactLines].join('\n');
      const navigationSummary =
        navigationResult.url && navigationResult.url.trim().length > 0
          ? `Navigated to ${navigationResult.url}`
          : 'Navigation completed.';

      // Build toolReason: prefer explicit reason, otherwise show URL
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Navigate: ${navigationResult.url}`
          : 'Navigate';

      // Fetch website memories (universal - available to all agents)
      let websiteMemories: EntityMemory[] = [];
      if (navigationResult.url) {
        try {
          const domain = websiteMemoryService.extractDomain(navigationResult.url);
          websiteMemories = await websiteMemoryService.getWebsiteMemories(domain);
        } catch (error) {
          console.warn('[NavigateTool] Failed to fetch website memories:', error);
        }
      }

      const structuredResponse = {
        success: navigationResult.success,
        sessionId: resolvedSessionId,
        windowId: resolvedBrowserId ?? null,
        url: navigationResult.url ?? null,
        title: navigationResult.title ?? null,
        capturePath: capturePath ?? null,
        traceZipPath: traceZipPath ?? null,
        consoleLogsPath: consoleLogsPath ?? null,
        networkRequestsPath: networkRequestsPath ?? null,
        memories: websiteMemories.length > 0 ? websiteMemories : undefined,
      };
      const structuredResponseText = JSON.stringify(structuredResponse, null, 2);

      // Get the browser's bundle ID for stream identification
      const browserType = (args.browserType as SupportedBrowserType) || 'chrome';
      const appId = getBrowserBundleId(browserType);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: navigationSummary,
          },
          {
            type: 'text',
            text: summaryMessage,
          },
          {
            type: 'text',
            text: artifactText,
          },
          {
            type: 'text',
            text: structuredResponseText,
          },
        ],
        isError: false,
        _meta: {
          action: 'navigate',
          appId,
          windowId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          resources: summary.resources,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate',
          sessionId,
          windowId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
