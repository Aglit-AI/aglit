import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';
import { sessionFileMirrorService } from '../../../../utils/session-file-mirror-service';

/**
 * View browser tool - captures browser screenshot and mirrors it into the session files workspace
 */
@injectable()
export class ViewBrowserTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_view';
  }

  get name(): string {
    return '1p_browser_view';
  }

  get description(): string {
    return 'Capture a screenshot of the current browser page and mirror it into the session files workspace for verification or debugging. ⚠️ Screenshots are no longer inlined as base64—open the mirrored file with your provider\'s native viewer, and prefer `1p_browser_execute_javascript` (or other DOM/JS tooling) when page structure or text is enough.';
  }

  get shortDescription(): string {
    return 'View browser screenshot';
  }

  get categories(): string[] {
    return ['Browser', 'Screenshot', 'View'];
  }

  get providerId(): string {
    return 'browser';
  }

  get autoExecute(): boolean {
    return true;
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
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    // browserId is optional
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
              text: `❌ No active browser session found for browserId "${browserId}". Run the navigate tool first to create one before capturing screenshots.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'view_browser',
            agentId,
            browserId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      // Capture screenshot
      console.log(`📸 [ViewBrowser] Capturing screenshot for session: ${sessionId}`);
      const screenshotPath = await this.browserService.captureScreenshot(sessionId);

      if (!screenshotPath) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ Failed to capture browser screenshot for session ${sessionId}.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'view_browser',
            browserId,
            sessionId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      // Get current page info
      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [ViewBrowser] Screenshot captured successfully`);

      const mirrorInfo = sessionFileMirrorService.mirrorFile(screenshotPath, context, {
        subdirectory: path.join('browser', 'screenshots'),
      });

      if (!mirrorInfo) {
        throw new Error('Failed to mirror browser screenshot into session workspace.');
      }

      let fileSizeLabel = 'unknown size';
      try {
        const stats = await fs.stat(screenshotPath);
        const kilobytes = stats.size / 1024;
        fileSizeLabel = `${kilobytes.toFixed(1)} KB`;
      } catch {
        // Best effort only
      }

      const mirrorUri = mirrorInfo.sessionUri ?? mirrorInfo.mirroredPath;
      const summary = [
        `📸 Browser screenshot captured`,
        `URL: ${currentUrl}`,
        `Title: ${title}`,
        `Browser ID: ${browserId}`,
        `Session: ${sessionId}`,
        `Session mirror: ${mirrorInfo.sessionRelativePath} (${fileSizeLabel})`,
        'Use your built-in viewer or tooling to open the mirrored file inside the sandbox.',
      ].join('\n');

      const content: CallToolResult['content'] = [
        {
          type: 'text',
          text: summary,
        },
        {
          type: 'resource_link',
          name: title || 'Browser Screenshot',
          description: `${title} - ${currentUrl}`,
          uri: mirrorUri,
          _meta: {
            'x-type-subtype': 'image',
            source: 'browser_view',
            screenshotPath,
            sessionId,
            browserId,
            url: currentUrl,
            title,
            sessionRelativePath: mirrorInfo.sessionRelativePath,
            sessionUri: mirrorInfo.sessionUri,
          },
        },
      ];

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          browserId,
          sessionId,
          url: currentUrl,
          title,
          screenshotPath,
          mirror: {
            sessionRelativePath: mirrorInfo.sessionRelativePath,
            sessionUri: mirrorInfo.sessionUri,
            mirroredPath: mirrorInfo.mirroredPath,
          },
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
        skipAutomaticCapture: true, // We already captured
      };
    } catch (error) {
      console.error(`❌ [ViewBrowser] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error capturing browser screenshot: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_browser',
          browserId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}
