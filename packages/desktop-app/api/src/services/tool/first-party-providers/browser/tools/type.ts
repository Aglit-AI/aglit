import { CallToolResult } from '@aglit-ai/types';
import { container, inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';
import { PlaywrightTextProcessor, TYPING_TOOL_DESCRIPTION_TEMPLATE } from '../../../shared/text-input-processor';
import { LiveStreamActionService } from '../../../../live-stream/live-stream-action-service';
import { deriveBrowserStreamId } from '../../../../provider-invocation/execution/utils/tool-event-utils';

/**
 * Type tool - types text into input elements and provides page overview
 */
@injectable()
export class TypeTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_type';
  }

  get name(): string {
    return '1p_browser_type';
  }

  get description(): string {
    return `Type text into the currently focused element. IMPORTANT: Click the input field first to ensure focus. Waits 300ms by default after typing - increase waitAfter for slower form validation.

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

    try {
      const agentId = this.resolveAgentId(args, context);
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
      const typeResult = await this.browserService.typeWithSpecialKeys(sessionId, args.text, {
        pressEnter: args.pressEnter || false,
        specialKeys: args.specialKeys || [],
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

Need a fresh screenshot? Run \`1p_browser_view\` to capture the current page.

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

      const finalResult: CallToolResult = {
        ...result,
        _meta: {
          ...(result._meta ?? {}),
          annotation: {
            type: 'type',
            preview: previewText,
            length: typeof args.text === 'string' ? args.text.length : 0,
          },
        },
      };

      if (context?.agentId && context?.sessionId && browserId) {
        try {
          const liveStreamActionService = container.resolve(LiveStreamActionService);
          const streamId = deriveBrowserStreamId(context.sessionId, { browserId });
          await liveStreamActionService.annotateLiveStreamWithAction(
            context.agentId,
            context.sessionId,
            streamId,
            finalResult
          );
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
}
