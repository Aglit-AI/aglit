import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { deriveBrowserStreamId } from '../../../../provider/support/tool-event-service';
import { TYPING_TOOL_DESCRIPTION_TEMPLATE } from '../../../shared/text-input-processor';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

/**
 * Type tool - types text into input elements and provides page overview
 */
@singleton()
export class TypeTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_type';
  }

  get name(): string {
    return 'p1_browser_type';
  }

  get displayName(): string {
    return 'Type in Browser';
  }

  get description(): string {
    return `Type text into the currently focused element. IMPORTANT: Click the input field first to ensure focus. Waits 300ms by default after typing - increase waitAfter for slower form validation. By default the tool clears any existing text via Select All + Backspace; set "clearBeforeType": false if you want to append instead.

${TYPING_TOOL_DESCRIPTION_TEMPLATE}

Browser-specific notes:
- Always click the input field before typing to ensure focus
- Use \\r at end of text to press Enter/submit forms (e.g., "password123\\r")
- For multi-field forms, type then click next field (no \\r needed between fields)
- Optional pressEnter parameter for backward compatibility
- Special keys can be sent via specialKeys array

Examples:
- {"text": "search query\\r"} - types and submits
- {"text": "username@example.com"} - just types without submitting
- {"text": "password", "waitAfter": 500} - wait longer for validation`;
  }

  get shortDescription(): string {
    return 'Type text into page input fields';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        text: {
          type: 'string',
          description:
            'Text to type into the currently focused element. Use \\r for Enter, \\t for Tab. Example: "search query\\r" submits the form.',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are typing here (e.g., "search issue number", "submit login"). Displayed alongside the live stream preview.',
        },
        pressEnter: {
          type: 'boolean',
          description: 'Whether to press Enter after typing (deprecated - use \\r in text instead)',
          default: false,
        },
        specialKeys: {
          type: 'array',
          description: 'Additional special keys to press after typing (e.g., ["Tab", "Escape"])',
          items: { type: 'string' },
          default: [],
        },
        clearBeforeType: {
          type: 'boolean',
          description:
            'When true (default), selects all existing text and clears it before typing. Set to false if you need to append without clearing.',
          default: true,
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after typing (for form validation)',
          default: 300,
        },
      },
      required: ['text'],
    };
  }

  validateArgs(args: any): void {
    if (!args.text && args.text !== '') {
      throw new Error('text parameter is required');
    }

    if (args.specialKeys && !Array.isArray(args.specialKeys)) {
      throw new Error('specialKeys must be an array');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    let sessionId: string | undefined;
    const reason = extractReasonFromArgs(args, '') || null;

    try {
      const agentId = this.resolveAgentId(args, context);
      const contextSessionId = context?.sessionId || 'default';

      // Check if this is an OSA session (no-sandbox on macOS)
      if (this.isOSASession(agentId, contextSessionId, browserId)) {
        return this.executeDesktopAutomationType(args, context, agentId, browserId, contextSessionId);
      }

      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for browserId "${browserId}". Use \`navigate\` to create a session before typing.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'type',
            agentId,
            browserId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      console.log(
        `⌨️ [Type] Typing text: "${args.text}" (session: ${sessionId}, browserId: ${browserId})`
      );

      // Perform the typing using enhanced method
      const clearBeforeType =
        args.clearBeforeType !== undefined ? Boolean(args.clearBeforeType) : true;
      const typeResult = await this.browserService.typeWithSpecialKeys(sessionId, args.text, {
        pressEnter: args.pressEnter || false,
        specialKeys: args.specialKeys || [],
        clearBehavior: clearBeforeType ? 'selectAllDelete' : 'none',
      });

      // Wait for any form validation or page changes
      const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
      await session.page.waitForTimeout(waitTime);

      // Get page state after typing
      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [Type] Typing completed: "${args.text}"`);

      // Background capture is automatically triggered by browser provider after tool execution

      // Generate minimal metadata without waiting for full capture
      const stats = this.browserService.getSessionStats(sessionId);
      const consoleErrorCount = session.consoleLogs.filter(log => log.type === 'error').length;
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(sessionId, {
          url: currentUrl,
          title,
        });

      const baseText = `Typing completed: "${args.text}"

Title: ${title}
URL: ${currentUrl}
Browser ID: ${browserId}

Monitoring:
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing


Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }
      const metadataRecord = metadata as unknown as Record<string, unknown>;
      metadataRecord.browserId = browserId;
      metadataRecord.clearBeforeType = clearBeforeType;
      if (reason) {
        metadataRecord.toolReason = reason;
      }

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
          action: 'type',
          sessionId: metadata.sessionId,
          agentId: metadata.agentId,
          browserId,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
          text: args.text,
          typeResult,
          humanReadableContent: metadata.humanReadableContent,
          // Full page text for analysis tools
          pageText: metadata.pageOverview?.pageText,
          // Summary stats
          stats: {
            consoleLogs: stats.consoleLogs,
            consoleErrors: consoleErrorCount,
            networkRequests: 'captured_via_tracing',
            viewport: metadata.pageOverview?.page?.viewport,
          },
          // Essential paths only
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageHtmlPath:
              metadata.paths.session.pageHtmlPath ?? metadata.paths.capture?.indexHtmlPath,
          },
          ...metadataRecord,
        },
      };

      const previewText =
        typeof args.text === 'string'
          ? args.text.length > 120
            ? `${args.text.slice(0, 120)}…`
            : args.text
          : '';

      // Build toolReason: prefer explicit reason, otherwise show typed text preview
      const toolReason = reason || (previewText ? `Typed: "${previewText}"` : 'Typed text');

      const finalResult: CallToolResult = {
        ...result,
        _meta: {
          ...(result._meta ?? {}),
          toolReason,
          annotation: {
            type: 'type',
            preview: previewText,
            length: typeof args.text === 'string' ? args.text.length : 0,
          },
        },
      };

      const annotationAgentId = agentId ?? context?.agentId;
      const annotationSessionId = sessionId ?? context?.sessionId;
      if (annotationAgentId && annotationSessionId && browserId) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const streamId = deriveBrowserStreamId(annotationSessionId, { browserId });
          await streamControllerService.annotateStreamAction({
            agentId: annotationAgentId,
            sessionId: annotationSessionId,
            streamId,
            streamType: 'browser',
            toolResult: finalResult,
          });
        } catch (error) {
          console.warn('⚠️  [BrowserType] Failed to annotate live stream:', error);
        }
      }

      return {
        result: finalResult,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      console.error(`❌ [Type] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error typing into element: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  /**
   * Execute type using desktop automation browser for no-sandbox sessions on macOS
   */
  private async executeDesktopAutomationType(
    args: any,
    context: ToolExecutionContext | undefined,
    agentId: string,
    browserId: string,
    sessionId: string
  ): Promise<BrowserToolRunResult> {
    console.log(
      `🍎 [Type] Using desktop automation browser for typing \"${args.text}\" (session: ${sessionId})`
    );

    const clearBeforeType =
      args.clearBeforeType !== undefined ? Boolean(args.clearBeforeType) : true;
    const typeResult = await this.browserService.typeWithSpecialKeys(sessionId, args.text, {
      pressEnter: args.pressEnter || false,
      clearBehavior: clearBeforeType ? 'selectAllDelete' : 'none',
    });

    if (!typeResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Desktop automation type failed: ${typeResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    // Wait after typing if specified
    const waitTime = args.waitAfter !== undefined ? args.waitAfter : 300;
    if (waitTime > 0) {
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

    // Get page info after typing
    const pageInfo = await this.browserService.getPageInfo(sessionId);

    const previewText =
      typeof args.text === 'string'
        ? args.text.length > 120
          ? `${args.text.slice(0, 120)}…`
          : args.text
        : '';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Typing completed: "${previewText}"

Title: ${pageInfo.title}
URL: ${pageInfo.url}
Browser ID: ${browserId}
Mode: Desktop automation

Session: ${sessionId}`,
        },
      ],
      isError: false,
      _meta: {
        action: 'type',
        browserId,
        agentId,
        text: args.text,
        url: pageInfo.url,
        title: pageInfo.title,
        mode: 'osa',
      },
    };

    return {
      result,
      sessionId,
      skipAutomaticCapture: true, // desktop automation doesn't have automatic capture
    };
  }
}
