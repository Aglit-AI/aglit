import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton, container } from 'tsyringe';

import {
  type BrowserSecurityOptions,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { getBrowserBundleId } from '../../../../core/browser/desktop-automation-browser-provider';
import { DesktopService } from '../../../../core/desktop-automation-service';

/**
 * Navigate with Debugger tool - enables JavaScript debugging via CDP
 *
 * This tool uses Playwright to navigate and automatically enables the
 * CDP Debugger domain, allowing breakpoints, stepping, and inspection.
 */
@singleton()
export class NavigateWithDebuggerTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate_with_debugger';
  }

  get name(): string {
    return 'p1_browser_navigate_with_debugger';
  }

  get shortDescription(): string {
    return 'Navigate with JS debugging enabled (sandboxed profile)';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    // Requires approval because it opens a sandboxed browser
    return false;
  }

  /**
   * Custom approval UI note for this tool
   */
  get approvalWarning(): string {
    return '🐛 This opens a sandboxed browser for debugging. Your cookies and login sessions will NOT be available.';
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

    if (args.pauseOnExceptions && !['none', 'uncaught', 'all'].includes(args.pauseOnExceptions)) {
      throw new Error('pauseOnExceptions must be "none", "uncaught", or "all"');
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
      typeof args?.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args?.windowId === 'number'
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

    // Always use Playwright (chrome runtime) for debugging - never OSA.
    // Chrome refuses to expose CDP on real user profiles for security, so we
    // need the isolated sandbox Playwright launches in order to attach.
    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'chrome', // Force Playwright, not OSA
      forkProfile: false, // Don't fork - use fresh sandboxed profile
      startInFocus: true, // Bring to front for debugging
    };

    try {
      // Navigate using Playwright
      const navigationResult = await this.browserService.navigateToUrl(
        sessionId,
        windowId,
        args.url,
        navigationOptions,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ?? 'Navigation failed. Please verify the URL or try again.';
        console.error(`❌ [NavigateWithDebugger] Navigation error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation with debugger failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate_with_debugger',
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

      if (!windowId && resolvedBrowserId) {
        try {
          const desktopService = container.resolve(DesktopService);
          await desktopService.moveWindowToVirtualDisplay({
            windowId: resolvedBrowserId,
            appId: getBrowserBundleId('chrome'),
          });
        } catch (error) {
          console.warn('[NavigateWithDebugger] Failed to move window to virtual display:', error);
        }
      }

      // Get the internal session ID for debugger management
      const internalSessionId = this.browserService.getInternalSessionId(
        resolvedSessionId,
        resolvedBrowserId
      );

      if (!internalSessionId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Navigation succeeded but could not find internal session for debugging. Try navigating again.',
            },
          ],
          isError: true,
        };
        return { result, sessionId: resolvedSessionId, skipAutomaticCapture: true };
      }

      // Initialize the debugger session
      const debuggerSession = await this.browserService.getDebuggerSession(internalSessionId, {
        agentId,
        sessionId: resolvedSessionId,
        windowId: resolvedBrowserId,
      });

      const browserIdForMeta = resolvedBrowserId ?? windowId;

      if (!debuggerSession) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation succeeded to ${navigationResult.url} but debugger could not be initialized. The page may have loaded before debugging was ready.`,
            },
          ],
          isError: false,
          _meta: {
            action: 'navigate_with_debugger',
            windowId: browserIdForMeta,
            url: navigationResult.url,
            title: navigationResult.title,
            debuggerEnabled: false,
          },
        };
        return { result, sessionId: resolvedSessionId, captureUrl: navigationResult.url };
      }

      // Configure pause on exceptions if requested
      const pauseOnExceptions = args.pauseOnExceptions || 'none';
      if (pauseOnExceptions !== 'none') {
        await this.browserService.setDebuggerPauseOnExceptions(
          internalSessionId,
          pauseOnExceptions
        );
      }

      // Get script count for summary
      const scripts = this.browserService.getDebuggerScripts(internalSessionId);
      const scriptCount = scripts.length;
      const jsScripts = scripts.filter(s => s.url.endsWith('.js') || s.url.includes('.js?'));

      const reasonText = extractReasonFromArgs(args, '') || null;
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Debug: ${navigationResult.url}`
          : 'Navigate with debugger';

      const summaryLines = [
        `✅ Navigated to ${navigationResult.url || args.url}`,
        '',
        `Title: ${navigationResult.title || '(loading...)'}`,
        `Browser ID: ${browserIdForMeta ?? '(pending)'}`,
        `Session: ${resolvedSessionId}`,
        '',
        '🐛 **JavaScript Debugging ENABLED**',
        '',
        `Scripts loaded: ${scriptCount} total (${jsScripts.length} .js files)`,
        `Pause on exceptions: ${pauseOnExceptions}`,
        '',
        'Available commands:',
        '• p1_browser_action (operation: view_logs) - View console output',
        '• p1_browser_action (operation: execute_javascript) - Evaluate expression',
        '',
        '⚠️ Note: This is a sandboxed profile without your cookies/logins.',
      ];

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: summaryLines.join('\n'),
          },
        ],
        isError: false,
        _meta: {
          action: 'navigate_with_debugger',
          windowId: browserIdForMeta,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          debuggerEnabled: true,
          scriptCount,
          pauseOnExceptions,
          internalSessionId,
        },
        metadata: {
          windowId: browserIdForMeta,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          debuggerEnabled: true,
          scriptCount,
          pauseOnExceptions,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [NavigateWithDebugger] Error: ${errorMessage}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation with debugger failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate_with_debugger',
          sessionId,
          windowId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
