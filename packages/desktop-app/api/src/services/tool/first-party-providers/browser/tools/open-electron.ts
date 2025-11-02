import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Open Electron tool - launches a new Electron-backed browsing session
 */
@injectable()
export class OpenElectronTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_open_electron';
  }

  get name(): string {
    return '1p_browser_open_electron';
  }

  get description(): string {
    return 'Open a new Electron-based browser session using a bundled Electron main script. Ideal for exercising the desktop application in an automated environment. Pair with `electron_logs` to retrieve main-process stdout/stderr and `view_logs` for renderer console output.';
  }

  get shortDescription(): string {
    return 'Launch Electron desktop bundles';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Desktop'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description:
            'Agent identifier used for session ownership. When omitted, the current session context must provide one.'
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple Electron sessions concurrently.',
          default: 'default'
        },
        mainEntryPath: {
          type: 'string',
          description:
            'Absolute or workspace-relative path to the Electron main bundle (e.g. packages/desktop-app/dist-electron/desktop-app/electron/main.js). This file must exist on disk.'
        },
        enableStream: {
          type: 'boolean',
          description: 'Automatically start a live browser stream for this Electron session so users can watch the desktop app in real time.',
          default: false
        },
        showDebugger: {
          type: 'boolean',
          description:
            'Open the Electron developer tools and stream console output for this session. Defaults to false.',
          default: false
        }
      },
      required: ['mainEntryPath']
    };
  }

  validateArgs(args: any): void {
    if (!args.mainEntryPath || typeof args.mainEntryPath !== 'string') {
      throw new Error(
        'mainEntryPath is required and must be a string pointing to the Electron bundle entry (e.g. packages/desktop-app/dist-electron/desktop-app/electron/main.js)'
      );
    }
    if (args.enableStream !== undefined && typeof args.enableStream !== 'boolean') {
      throw new Error('enableStream must be a boolean when provided');
    }
    if (args.showDebugger !== undefined && typeof args.showDebugger !== 'boolean') {
      throw new Error('showDebugger must be a boolean when provided');
    }
  }

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    const sessionId = context?.sessionId || this.browserService.generateSessionId();
    const enableStream = args.enableStream === true;
    const showDebugger = args.showDebugger === true;

    let streamRequested = false;
    let consoleStreamRequested = false;

    try {
      const agentId = this.resolveAgentId(args, context);

      const existingSession = this.browserService.getSession(sessionId);
      if (existingSession) {
        console.log(`🧹 [OpenElectron] Session ${sessionId} already exists, clearing stored data before relaunch.`);
        await this.browserService.clearSessionData(sessionId, agentId, browserId).catch(error => {
          console.warn(`⚠️ [OpenElectron] Failed to clear session data, continuing:`, error);
        });
      }

      const session = await this.browserService.getOrCreateSession(
        sessionId,
        {
          runtime: 'electron',
          timeoutMs: 15000,
          electronMainPath: args.mainEntryPath
        },
        agentId,
        browserId
      );

      const requestConsoleStream = (metadata?: Record<string, unknown>) => {
        if (!context?.streamUpdate || consoleStreamRequested) {
          return;
        }
        try {
          context.streamUpdate('browser_console_stream_enable', {
            sessionId,
            streamId: `${sessionId}:browser_console`,
            toolName: 'Browser Console',
            includeHistory: true,
            metadata: {
              requestedBy: this.id,
              requestedAt: new Date().toISOString(),
              runtime: 'electron',
              browserId,
              ...(metadata ?? {}),
            },
          });
          consoleStreamRequested = true;
          console.log(
            `📡 [OpenElectron] Requested console stream for Electron session ${sessionId} (agent: ${agentId})`
          );
        } catch (error) {
          console.warn(
            `⚠️ [OpenElectron] Failed to request console stream for session ${sessionId}:`,
            error
          );
        }
      };

      if (showDebugger) {
        try {
          await this.browserService.ensureDeveloperConsoleVisible(sessionId, {
            agentId,
            force: true,
            waitMs: 500,
          });
        } catch (error) {
          console.warn(
            `⚠️ [OpenElectron] Failed to open developer console for session ${sessionId}:`,
            error
          );
        }

        requestConsoleStream();
      }

      if (enableStream && context?.streamUpdate) {
        const streamLabel = 'Electron Desktop';
        try {
          const payload = {
            sessionId,
            streamId: `${sessionId}:electron`,
            toolName: streamLabel,
            reason: 'open_electron',
            force: true,
            metadata: {
              requestedBy: this.id,
              requestedAt: new Date().toISOString(),
              runtime: 'electron',
              browserStreamLabel: streamLabel,
              browserId,
            },
          };

          context.streamUpdate('browser_stream_enable', payload);
          streamRequested = true;
          console.log(
            `📡 [OpenElectron] Requested browser stream for Electron session ${sessionId} (agent: ${agentId})`
          );
        } catch (streamError) {
          console.warn(
            `⚠️ [OpenElectron] Failed to request browser stream for session ${sessionId}:`,
            streamError
          );
        }
      }

      // Always request console stream so renderer logs are visible even when DevTools stay hidden.
      requestConsoleStream({ autoRequested: showDebugger ? 'with_devtools' : 'headless_console' });

      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: [
            '🎯 Electron session opened successfully!',
            '',
            `**Session ID**: ${sessionId}`,
            `**Browser ID**: ${browserId}`,
            args.mainEntryPath ? `**Main Entry**: ${args.mainEntryPath}` : null,
            consoleStreamRequested
              ? '**Console Stream**: requested'
              : '**Console Stream**: failed to enable (see logs)',
            enableStream
              ? streamRequested
                ? '**Live Stream**: requested'
                : '**Live Stream**: failed to enable (see logs)'
              : '**Live Stream**: skipped (enableStream=false)',
          ]
            .filter(Boolean)
            .join('\n'),
        }],
        isError: false,
        _meta: {
          sessionId,
          agentId: session.agentId,
          runtime: 'electron',
           browserId,
          mainEntryPath: args.mainEntryPath,
          wasExistingSession: !!existingSession,
          streamRequested,
          enableStream,
          consoleStreamRequested,
          showDebugger,
        }
      };
      return {
        result,
        sessionId,
        captureUrl: (() => {
          try {
            return session.page.url();
          } catch {
            return undefined;
          }
        })()
      };
    } catch (error) {
      console.error(`❌ [OpenElectron] Error: ${error}`);
      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `Error opening Electron session: ${error instanceof Error ? error.message : error}`
        }],
        isError: true,
        _meta: {
          sessionId,
          browserId,
          agentId: args.agentId || context?.agentId,
          enableStream,
          streamRequested,
          consoleStreamRequested,
          showDebugger,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true
      };
    }
  }
}
