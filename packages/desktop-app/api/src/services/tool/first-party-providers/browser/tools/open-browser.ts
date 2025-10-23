import { CallToolResult } from '@aglit-ai/types';
import { pathToFileURL } from 'url';
import { inject, injectable } from 'tsyringe';
import {
  BrowserSecurityOptions,
  BrowserService,
  type BrowserToolMetadata,
} from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Open browser tool - creates a new browser session
 */
@injectable()
export class OpenBrowserTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_open_browser';
  }

  get name(): string {
    return '1p_browser_open_browser';
  }

  get description(): string {
    return 'Open a new browser session. Creates a visible browser window ready for navigation and interaction. If you are trying to demo something to the user or get the user to complete a workflow, have startInFocus be set to true.';
  }

  get shortDescription(): string {
    return 'Open new browser sessions';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        // headless: {  // Commented out - always run in headed mode
        //   type: 'boolean',
        //   description: 'Run browser in headless mode',
        //   default: false
        // },
        url: {
          type: 'string',
          description:
            'URL to navigate to immediately after opening browser. This field is required.',
        },
        // startInFocus: {
        //   type: 'boolean',
        //   description:
        //     'Launch the browser window in the foreground. Set to false for background automation to avoid distracting the user (recommended for AI agents). Defaults to true.',
        //   default: true,
        // },
        displayNumber: {
          type: 'number',
          description:
            'Which display/screen to open the browser on (0 = primary, 1 = secondary, etc.)',
          default: 0,
        },
        show_debugger: {
          type: 'boolean',
          description:
            'Open the browser developer tools and stream the JavaScript console output live to the session viewer. Defaults to false.',
          default: false,
        },
      },
      required: ['url'],
    };
  }

  validateArgs(args: any): void {
    super.validateArgs(args);

    if (args.show_debugger !== undefined && typeof args.show_debugger !== 'boolean') {
      throw new Error('show_debugger must be a boolean');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const sessionId =
      args.sessionId || context?.sessionId || this.browserService.generateSessionId();
    const showDebuggerRequested = args.show_debugger === true;
    const consoleStreamLabel = 'Browser Console';
    const resolvedAgentId = args.agentId || context?.agentId;

    const normalizeUrl = (value: string | null | undefined): string | null => {
      if (!value) {
        return null;
      }
      try {
        return new URL(value).href;
      } catch {
        return value;
      }
    };

    let consoleStreamRequested = false;
    let videoStreamRequested = false;

    try {
      const options: BrowserSecurityOptions = {
        // headless: args.headless ?? false,  // Commented out - always run in headed mode
        timeoutMs: 10000,
        browserProfileId: args.browserProfileId,
        runtime: 'chromium',
        startInFocus: args.startInFocus !== undefined ? Boolean(args.startInFocus) : false,
        displayNumber: args.displayNumber,
      };

      // Validate that agent ID is provided
      const agentId = resolvedAgentId;
      if (!agentId) {
        throw new Error('Agent ID is required for browser session management');
      }

      const ensureStreams = async () => {
        if (!showDebuggerRequested) {
          return;
        }

        try {
          await this.browserService.ensureDeveloperConsoleVisible(sessionId, {
            agentId,
            force: true,
            waitMs: 500,
          });
          console.log(
            `🛠️ [OpenBrowser] Developer console requested for session ${sessionId} (agent: ${agentId})`
          );
        } catch (error) {
          console.warn(
            `⚠️ [OpenBrowser] Failed to open developer console for session ${sessionId}:`,
            error
          );
        }

        if (context?.streamUpdate) {
          if (!consoleStreamRequested) {
            try {
              context.streamUpdate('browser_console_stream_enable', {
                sessionId,
                streamId: `${sessionId}:browser_console`,
                toolName: consoleStreamLabel,
                includeHistory: true,
                metadata: {
                  requestedBy: this.id,
                  requestedAt: new Date().toISOString(),
                },
              });
              consoleStreamRequested = true;
            } catch (streamError) {
              console.warn(
                `⚠️ [OpenBrowser] Failed to emit browser_console_stream_enable for session ${sessionId}:`,
                streamError
              );
            }
          }

          if (!videoStreamRequested) {
            try {
              context.streamUpdate('browser_stream_enable', {
                sessionId,
                streamId: `${sessionId}:browser`,
                toolName: 'Browser Stream',
                reason: 'developer_console',
                force: true,
                metadata: {
                  requestedBy: this.id,
                  requestedAt: new Date().toISOString(),
                },
              });
              videoStreamRequested = true;
            } catch (streamError) {
              console.warn(
                `⚠️ [OpenBrowser] Failed to emit browser_stream_enable for session ${sessionId}:`,
                streamError
              );
            }
          }
        }
      };

      // Check if session already exists so we can optionally reuse it
      const existingSession = this.browserService.getSession(sessionId);

      if (existingSession) {
        console.log(`🔁 [OpenBrowser] Session ${sessionId} already active; considering reuse.`);
      } else {
        console.log(`🚀 [OpenBrowser] Creating browser session: ${sessionId}`);
      }

      if (!existingSession && !args.url) {
        throw new Error('URL is required to open a browser session');
      }

      if (existingSession) {
        let currentUrl: string | null = null;
        let currentTitle: string | null = null;
        try {
          currentUrl = existingSession.page.url();
        } catch {
          currentUrl = null;
        }
        try {
          currentTitle = await existingSession.page.title();
        } catch {
          currentTitle = null;
        }

        const normalizedCurrentUrl = normalizeUrl(currentUrl);

        const normalizedTargetUrl = normalizeUrl(args.url);

        const shouldNoOp = !args.url || normalizedTargetUrl === normalizedCurrentUrl;

        if (shouldNoOp) {
          await ensureStreams();

          const { metadata, preview: metadataPreview } =
            await this.browserService.getLightweightMetadata(existingSession.sessionId, {
              url: normalizedCurrentUrl || undefined,
              title: currentTitle || 'Browser Session',
            });

          const baseText = `🆔 **Browser Session ID:** \`${sessionId}\`\n\n⚡ Browser session already active. Reusing existing window.`;

          const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

          const result: CallToolResult = {
            content: [
              {
                type: 'text',
                text: contentText,
              },
            ],
            isError: false,
            metadata,
            _meta: {
              metadata,
              sessionId,
              agentId,
              wasExistingSession: true,
              startInFocus: options.startInFocus,
              reusedExistingSession: true,
              showDebugger: showDebuggerRequested,
              consoleStreamRequested,
              videoStreamRequested,
            },
          };

          const screenshotContent = this.buildScreenshotResource(metadata);
          if (screenshotContent) {
            result.content.push(screenshotContent);
          }

          return {
            result,
            sessionId,
            captureUrl: normalizedCurrentUrl ?? undefined,
          };
        }
      }

      const navigationResult = await this.browserService.navigateToUrl(
        sessionId,
        args.url,
        options,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ??
          'Navigation failed. Please verify the URL or try again with a new session.';
        console.error(`❌ [OpenBrowser] Navigation error: ${failureMessage}`);

        await ensureStreams();

        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Error opening browser: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            agentId,
            showDebugger: showDebuggerRequested,
            consoleStreamRequested,
            videoStreamRequested,
          },
        };
        return {
          result,
          sessionId,
          captureUrl: args.url,
          skipAutomaticCapture: true,
        };
      }

      await ensureStreams();

      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(navigationResult.sessionId, {
          url: navigationResult.url,
          title: navigationResult.title,
        });

      const baseText = `🆔 **Browser Session ID:** \`${sessionId}\`

🎯 Browser session opened successfully!

**URL:** ${navigationResult.url}
**Title:** ${navigationResult.title || 'Unknown'}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: contentText,
          },
        ],
        isError: false,
        metadata,
        _meta: {
          metadata,
          sessionId,
          agentId,
          wasExistingSession: !!existingSession,
          startInFocus: options.startInFocus,
          showDebugger: showDebuggerRequested,
          consoleStreamRequested,
          videoStreamRequested,
        },
      };

      const screenshotContent = this.buildScreenshotResource(metadata);
      if (screenshotContent) {
        result.content.push(screenshotContent);
      }

      return {
        result,
        sessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      console.error(`❌ [OpenBrowser] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error opening browser: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          agentId: resolvedAgentId,
          showDebugger: showDebuggerRequested,
          consoleStreamRequested,
          videoStreamRequested,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  private buildScreenshotResource(
    metadata: BrowserToolMetadata
  ): CallToolResult['content'][number] | null {
    const hostScreenshotPath =
      metadata.paths.session.hostPaths?.screenshotPath ?? undefined;
    const sharedScreenshotPath =
      metadata.paths.session.screenshotPath ?? metadata.screenshotPath ?? undefined;
    const sessionAssetUri = this.browserService.toSessionAssetUri(hostScreenshotPath);
    const fileUri = hostScreenshotPath ? pathToFileURL(hostScreenshotPath).toString() : undefined;
    const screenshotUri = sessionAssetUri ?? fileUri;

    if (!screenshotUri) {
      return null;
    }

    return {
      type: 'resource_link',
      name: 'Screenshot',
      uri: screenshotUri,
      mimeType: 'image/png',
      description: sharedScreenshotPath ?? 'Latest screenshot',
      _meta: {
        sessionId: metadata.sessionId,
        screenshotPath: sharedScreenshotPath ?? hostScreenshotPath,
        hostScreenshotPath: hostScreenshotPath ?? sharedScreenshotPath,
        sessionAssetUri,
        fileUri,
        source: 'browser_auto_capture',
        'x-type': 'image',
        'x-type-subtype': 'image',
      },
    };
  }
}
