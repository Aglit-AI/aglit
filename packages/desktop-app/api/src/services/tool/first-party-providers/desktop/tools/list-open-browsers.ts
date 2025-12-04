import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { enumerateWindows, getAppIconBase64 } from '../../../../core/window';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Browser types we support
 */
type BrowserApp = 'chrome' | 'safari' | 'firefox' | 'edge' | 'arc' | 'brave' | 'opera';

interface BrowserInfo {
  app: BrowserApp;
  bundleId: string;
  appName: string;
}

const BROWSER_REGISTRY: BrowserInfo[] = [
  { app: 'chrome', bundleId: 'com.google.Chrome', appName: 'Google Chrome' },
  { app: 'safari', bundleId: 'com.apple.Safari', appName: 'Safari' },
  { app: 'firefox', bundleId: 'org.mozilla.firefox', appName: 'Firefox' },
  { app: 'edge', bundleId: 'com.microsoft.edgemac', appName: 'Microsoft Edge' },
  { app: 'arc', bundleId: 'company.thebrowser.Browser', appName: 'Arc' },
  { app: 'brave', bundleId: 'com.brave.Browser', appName: 'Brave Browser' },
  { app: 'opera', bundleId: 'com.operasoftware.Opera', appName: 'Opera' },
];

/**
 * List Open Browsers Tool
 *
 * Lists all open browser windows on the system (Chrome, Safari, Firefox, etc.)
 * allowing the agent to discover and work with existing browser windows.
 */
export class DesktopListBrowsersTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_list_browsers';
  }

  get name(): string {
    return 'p1_desktop_list_browsers';
  }

  get displayName(): string {
    return 'List Open Browsers';
  }

  get description(): string {
    return `List all open browser windows on the system (Chrome, Safari, Firefox, Edge, Arc, Brave, Opera).

Returns information about each browser window including:
- Window ID (for use with browser tools)
- Browser application name
- Window/tab title
- Window position and size
- Whether it's the frontmost window

Use this tool to discover existing browser windows before navigating or interacting with them.`;
  }

  get shortDescription(): string {
    return 'List open browser windows';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Browser', 'List'];
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserApp: {
          type: 'string',
          enum: ['all', 'chrome', 'safari', 'firefox', 'edge', 'arc', 'brave', 'opera'],
          description: 'Filter by browser application. Default: "all"',
          default: 'all',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (
      args.browserApp &&
      !['all', 'chrome', 'safari', 'firefox', 'edge', 'arc', 'brave', 'opera'].includes(
        args.browserApp
      )
    ) {
      throw new Error(
        'browserApp must be one of: all, chrome, safari, firefox, edge, arc, brave, opera'
      );
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.validateArgs(args);

    try {
      const filter = args.browserApp || 'all';

      // Collect all browser sources
      interface BrowserEntry {
        type: 'playwright' | 'osa' | 'window';
        id: string;
        browserId?: string;
        sessionId?: string;
        windowId?: string;
        windowNumber?: number;
        browserApp: string;
        appName: string;
        bundleId: string;
        title: string;
        url?: string;
        isActive: boolean;
        isFrontmost?: boolean;
        bounds?: { x: number; y: number; width: number; height: number };
      }

      const allBrowsers: BrowserEntry[] = [];

      // 1. Get Playwright browser sessions from BrowserService
      try {
        const browserService = container.resolve<BrowserService>('BrowserService');
        const playwrightSessions = browserService.listSessions();

        for (const session of playwrightSessions) {
          // All Playwright sessions are playwright type
          const browserApp = 'playwright';
          // Get current URL from page (sync call in Playwright)
          let currentUrl: string | undefined;
          let isActive = true;
          try {
            currentUrl = session.page?.url() || undefined;
            // Check if session is still active by checking if page is not closed
            isActive = session.page && !session.page.isClosed();
          } catch {
            isActive = false;
          }

          if (filter === 'all' || filter === browserApp || filter === 'playwright') {
            allBrowsers.push({
              type: 'playwright',
              id: session.sessionId,
              sessionId: session.sessionId,
              browserApp: browserApp,
              appName: 'Playwright Browser',
              bundleId: 'com.aglit.playwright',
              title: currentUrl || '(no page loaded)',
              url: currentUrl,
              isActive,
            });
          }
        }
      } catch (err) {
        console.warn('⚠️ [DesktopListBrowsers] Could not get Playwright sessions:', err);
      }

      // 2. Get open browser windows (macOS only for now)
      if (process.platform === 'darwin') {
        const browsersToCheck =
          filter === 'all' || filter === 'playwright'
            ? BROWSER_REGISTRY
            : BROWSER_REGISTRY.filter(b => b.app === filter);

        for (const browser of browsersToCheck) {
          try {
            const windows = await enumerateWindows({ bundleId: browser.bundleId });
            for (const window of windows) {
              allBrowsers.push({
                type: 'window',
                id: window.id,
                windowId: window.id,
                windowNumber: window.windowNumber,
                browserApp: browser.app,
                appName: browser.appName,
                bundleId: browser.bundleId,
                title: window.title || '(untitled)',
                isActive: window.isOnScreen,
                isFrontmost: window.isFrontmost,
                bounds: window.bounds,
              });
            }
          } catch {
            // Browser not running, skip
          }
        }
      }

      if (allBrowsers.length === 0) {
        const appFilter = filter !== 'all' ? ` for ${filter}` : '';
        return this.formatSuccessResult(
          `No browser sessions found${appFilter}.\n\nTo open a browser:\n- Use browser navigation tools to launch a Playwright session\n- Launch your preferred browser application`,
          { browsers: [], playwrightSessions: 0, openWindows: 0 }
        );
      }

      // Get icons for each browser app
      const iconCache = new Map<string, string | null>();
      for (const browser of allBrowsers) {
        if (!iconCache.has(browser.bundleId)) {
          const icon = await getAppIconBase64(browser.bundleId).catch(() => null);
          iconCache.set(browser.bundleId, icon);
        }
      }

      // Count by type
      const playwrightSessions = allBrowsers.filter(b => b.type === 'playwright');
      const openWindows = allBrowsers.filter(b => b.type === 'window');

      // Format output
      const browserList = allBrowsers.map((b, index) => ({
        index: index + 1,
        type: b.type,
        id: b.id,
        browserId: b.browserId,
        sessionId: b.sessionId,
        windowId: b.windowId,
        windowNumber: b.windowNumber,
        browserApp: b.browserApp,
        appName: b.appName,
        bundleId: b.bundleId,
        title: b.title,
        url: b.url,
        isActive: b.isActive,
        isFrontmost: b.isFrontmost || false,
        bounds: b.bounds,
        icon: iconCache.get(b.bundleId),
      }));

      const typeLabels: Record<string, string> = {
        playwright: '🎭 Playwright',
        osa: '🍎 OSA',
        window: '📺 Window',
      };

      const content = [
        `### Browser Sessions (${allBrowsers.length} total)`,
        '',
        `**Playwright Sessions:** ${playwrightSessions.length} | **Open Windows:** ${openWindows.length}`,
        '',
        '| # | Type | Browser | Title/URL | ID | Active |',
        '|---|------|---------|-----------|-----|--------|',
        ...browserList.map(
          b =>
            `| ${b.index} | ${typeLabels[b.type] || b.type} | ${b.appName} | ${(b.url || b.title).substring(0, 35)}${(b.url || b.title).length > 35 ? '...' : ''} | \`${b.browserId || b.sessionId || b.windowId}\` | ${b.isActive ? '✓' : ''} |`
        ),
        '',
        '**Usage:**',
        '- Playwright sessions: Use `browser_id` or `session_id` with browser tools',
        '- Open windows: Use window ID with desktop app tools (e.g., `p1_desktop_focus_window`, `p1_desktop_set_bounds`)',
        '',
        '**Supported browsers:** Chrome, Safari, Firefox, Edge, Arc, Brave, Opera',
      ].join('\n');

      return this.formatSuccessResult(content, {
        browsers: browserList,
        count: allBrowsers.length,
        playwrightSessions: playwrightSessions.length,
        openWindows: openWindows.length,
      });
    } catch (error: any) {
      console.error(`❌ [DesktopListBrowsers] Error:`, error);
      return this.formatErrorResult(
        error?.message || 'Failed to list browsers',
        { error: error?.message }
      );
    }
  }
}
