import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  type BrowserSecurityOptions,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { isElectronAutomationDiagnosticUrl, isLegacyElectronAutomationWindowId } from './navigate';

const hasNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const resolveAttachWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return undefined;
};

const resolveAttachRuntime = (value: unknown): 'electron-automation' | 'chrome' | null => {
  if (!hasNonEmptyString(value)) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'electron-automation' || normalized === 'electron_automation') {
    return 'electron-automation';
  }
  if (normalized === 'chrome') {
    return 'chrome';
  }
  return null;
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

@singleton()
export class AttachDebuggerTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_attach_debugger';
  }

  get name(): string {
    return 'p1_browser_attach_debugger';
  }

  get shortDescription(): string {
    return 'Attach to an Electron automation target and start a browser session';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    const runtime = resolveAttachRuntime(args.runtime);
    if (args.runtime !== undefined && !runtime) {
      throw new Error('attach_debugger only supports runtime "chrome" or "electron-automation"');
    }
    if (
      runtime === 'chrome' ||
      (runtime !== 'electron-automation' && this.getTabId(args) !== undefined)
    ) {
      if (this.getTabId(args) === undefined) {
        throw new Error('attach_debugger requires a Chrome tabId');
      }
      return;
    }

    const windowId = resolveAttachWindowId(args?.windowId);
    if (!windowId) {
      throw new Error('attach_debugger requires a real OS windowId');
    }
    if (isLegacyElectronAutomationWindowId(windowId)) {
      throw new Error('attach_debugger requires a real OS windowId, not a synthetic app target');
    }

    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const chromeTabId = this.getTabId(args);
    const runtime = resolveAttachRuntime(args.runtime);
    if (runtime === 'chrome' || (runtime !== 'electron-automation' && chromeTabId !== undefined)) {
      if (chromeTabId === undefined) {
        const result: CallToolResult = {
          content: [{ type: 'text', text: 'attach_debugger requires a Chrome tabId' }],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }
      const attached = await this.browserService.attachDebuggerToTab(chromeTabId);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: attached.success
              ? `Debugger attached to tab ${attached.tabId ?? chromeTabId} and left attached.`
              : `Failed to attach debugger: ${attached.error || 'unknown error'}`,
          },
        ],
        isError: !attached.success,
        _meta: { action: 'attach_debugger', tabId: chromeTabId },
      };
      return { result, skipAutomaticCapture: true };
    }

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

    const providedWindowId = resolveAttachWindowId(args?.windowId);
    const contextWindowId = resolveAttachWindowId(context?.windowId);
    const targetWindowId = providedWindowId || contextWindowId;

    if (!targetWindowId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'attach_debugger requires a real OS windowId',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    if (isLegacyElectronAutomationWindowId(targetWindowId)) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'attach_debugger requires a real OS windowId, not a synthetic app target.',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }
    const tabId = this.getTabId(args);
    const contextSessionId = context?.sessionId;
    const requestedSessionId = targetWindowId ? undefined : contextSessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      requestedSessionId,
      targetWindowId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    const timeoutCap = BrowserService.DEFAULT_NAVIGATION_TIMEOUT_MS;
    const timeoutMs =
      typeof args.timeout_ms === 'number'
        ? Math.max(1000, Math.min(args.timeout_ms, timeoutCap))
        : timeoutCap;
    const explicitOpenInBackground =
      args.openInBackground === true || args.background === true || args.active === false;
    const explicitForegroundPreference =
      args.openInBackground === false || args.background === false || args.active === true;
    const openInBackground = explicitOpenInBackground
      ? true
      : explicitForegroundPreference
        ? false
        : true;

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'electron-automation',
      forkProfile: true,
      forcePlaywright: true,
      tabId,
      openInBackground,
      allowElectronRelaunchRecovery: args.allowElectronRelaunchRecovery === true,
    };
    const attachTimeoutMs = Math.max(5_000, Math.min(timeoutMs, 15_000));

    try {
      const attachedSession = await withTimeout(
        this.browserService.getOrCreateSession(
          sessionId,
          navigationOptions,
          agentId,
          targetWindowId
        ),
        attachTimeoutMs,
        'Attach debugger'
      );

      let url = '';
      let title = '';
      try {
        url = attachedSession.page.url();
      } catch {
        url = '';
      }
      try {
        title = await attachedSession.page.title();
      } catch {
        title = '';
      }

      if (isElectronAutomationDiagnosticUrl(url)) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text:
                `Attach failed: connected to CDP diagnostics endpoint (${url}) instead of the app UI. ` +
                'Attach using the app id (not /json/version).',
            },
          ],
          isError: true,
          _meta: {
            action: 'attach_debugger',
            sessionId: attachedSession.sessionId,
            windowId: attachedSession.windowId || targetWindowId,
            agentId,
          },
        };
        return { result, sessionId: attachedSession.sessionId, skipAutomaticCapture: true };
      }

      const resolvedSessionId = attachedSession.sessionId || sessionId;
      const resolvedWindowId =
        typeof attachedSession.windowId === 'string' && attachedSession.windowId.trim().length > 0
          ? attachedSession.windowId.trim()
          : targetWindowId;

      if (context && resolvedWindowId) {
        (context as ToolExecutionContext).windowId = resolvedWindowId;
      }

      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(resolvedSessionId, {
          url,
          title,
          agentId,
          windowId: resolvedWindowId,
        });

      const metadataRecord = metadata as unknown as Record<string, unknown>;
      metadataRecord.windowId = resolvedWindowId;

      const stats = metadata.sessionStats;
      const consoleErrorCount =
        metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
          .length || 0;
      const reasonText = extractReasonFromArgs(args, '') || null;

      const summary = this.buildBrowserActionSummary({
        actionLabel: 'Attach Debugger',
        windowId: resolvedWindowId,
        metadata,
        url,
        title,
        metadataPreview,
        reasonText,
        detailLines: [
          `Console logs captured: ${stats.consoleLogs}`,
          `Console errors observed: ${consoleErrorCount}`,
        ],
      });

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
      const pageHtmlPath =
        summary.resources.pageHtml ||
        resolveSharedPath(capturePaths?.indexHtmlPath, sessionPaths?.pageHtmlPath);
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
        `• pageHtmlPath: ${
          pageHtmlPath
            ? `${pageHtmlPath} (use p1_file view/search to inspect layout)`
            : 'Unavailable (page HTML not captured)'
        }`,
        `• consoleLogsPath: ${consoleLogsPath ?? 'Unavailable (console logs not captured)'}`,
        `• networkRequestsPath: ${networkRequestsPath ?? 'Unavailable (network logs unavailable)'}`,
      ];
      const artifactText = ['**Captured Artifacts**', ...artifactLines].join('\n');

      const toolReason = reasonText ? reasonText : `Attach debugger: ${resolvedWindowId}`;
      const metadataWithPresentation = metadata as unknown as Record<string, unknown>;
      const appIcon =
        typeof metadataWithPresentation.appIcon === 'string' &&
        metadataWithPresentation.appIcon.trim().length > 0
          ? metadataWithPresentation.appIcon.trim()
          : null;
      const structuredResponse = {
        success: true,
        action: 'attach_debugger',
        sessionId: resolvedSessionId,
        windowId: this.normalizeWindowIdForDisplay(resolvedWindowId),
        runtime: 'electron-automation',
        url: url || null,
        title: title || null,
        appIcon,
        capturePath: capturePath ?? null,
        traceZipPath: traceZipPath ?? null,
        pageHtmlPath: pageHtmlPath ?? null,
        consoleLogsPath: consoleLogsPath ?? null,
        networkRequestsPath: networkRequestsPath ?? null,
      };

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Attached to electron automation window "${resolvedWindowId}".`,
          },
          {
            type: 'text',
            text: summary.message,
          },
          {
            type: 'text',
            text: artifactText,
          },
          {
            type: 'text',
            text: JSON.stringify(structuredResponse, null, 2),
          },
        ],
        isError: false,
        _meta: {
          action: 'attach_debugger',
          sessionId: resolvedSessionId,
          windowId: resolvedWindowId,
          url,
          title,
          toolReason,
          ...(appIcon ? { appIcon } : {}),
          resources: summary.resources,
          result: structuredResponse,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: url || undefined,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Attach debugger failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'attach_debugger',
          sessionId,
          windowId: targetWindowId,
          agentId,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }
  }
}
