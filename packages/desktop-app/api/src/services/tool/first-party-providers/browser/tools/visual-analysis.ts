import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  analyzeImageAttachment,
  prepareImageAttachment,
} from '../../common/capture-analysis-helper';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

@injectable()
export class BrowserVisualAnalysisTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_visual_analysis';
  }

  get name(): string {
    return '1p_browser_visual_analysis';
  }

  get description(): string {
    return 'Last-resort visual inspection for a browser tab. Only call this after DOM helpers (1p_browser_execute_javascript, accessibility parsing, trace/network data) cannot answer your question. This captures a screenshot and asks an LLM to describe it, so lean on scripted inspection first and treat this as a confirmation step for layout/visual issues.';
  }

  get shortDescription(): string {
    return 'Browser screenshot, analyzed cautiously';
  }

  get categories(): string[] {
    return ['Browser', 'Screenshot', 'Visual Analysis'];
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
        query: {
          type: 'string',
          description:
            'What do you need to confirm from this screenshot? Example: "Is the LinkedIn composer visible at the top?" Be concise and specific.',
        },
      },
      required: ['query'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args?.query !== 'string' || args.query.trim().length === 0) {
      throw new Error(
        'query is required and must describe the verification you need from the screenshot.'
      );
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    const query = typeof args?.query === 'string' ? args.query.trim() : undefined;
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
      console.log(`📸 [BrowserVisualAnalysis] Capturing screenshot for session: ${sessionId}`);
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

      console.log(`✅ [BrowserVisualAnalysis] Screenshot captured successfully`);

      let fileSizeLabel = 'unknown size';
      try {
        const stats = await fs.stat(screenshotPath);
        const kilobytes = stats.size / 1024;
        fileSizeLabel = `${kilobytes.toFixed(1)} KB`;
      } catch {
        // Best effort only
      }

      const screenshotExt = path.extname(screenshotPath).replace('.', '').toLowerCase();
      const mimeType = FORMAT_MIME_TYPE[screenshotExt] ?? 'image/webp';
      const sessionAssetUri = this.browserService.toSessionAssetUri(screenshotPath);
      const resourceUri = sessionAssetUri ?? screenshotPath;

      const summaryLines = [
        `📸 Browser screenshot captured`,
        `URL: ${currentUrl}`,
        `Title: ${title}`,
        `Browser ID: ${browserId}`,
        `Session: ${sessionId}`,
        `Size: ${fileSizeLabel}`,
        resourceUri ? `File: ${resourceUri}` : 'File: (not available)',
      ];
      if (query) {
        summaryLines.push(`Query: ${query}`);
      }
      summaryLines.push(
        '',
        'Inline screenshot is resized/compressed for analysis (target ≤50KB). Use the session asset path for full fidelity.',
        'Prefer DOM/JS helpers before falling back to this tool.'
      );
      const summary = summaryLines.join('\n');

      const screenshotMeta = {
        browserId,
        sessionId,
        screenshotPath,
        sessionAssetUri,
        url: currentUrl,
        title,
        query,
        mimeType,
      };
      const content: CallToolResult['content'] = [];

      if (resourceUri) {
        content.push({
          type: 'resource_link',
          name: title ? `Browser screenshot – ${title}` : 'Browser screenshot',
          uri: resourceUri,
          description: 'Captured browser screenshot for visual inspection.',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: resourceUri,
            browserId,
            sessionId,
            screenshotPath,
            mimeType,
            url: currentUrl,
            title,
          },
        });
      }
      let analysisFailure: string | undefined;

      if (query) {
        const analysisAgentId = context?.agentId ?? agentId;
        const analysisSessionId = context?.sessionId ?? sessionId;

        if (!analysisAgentId || !analysisSessionId) {
          console.warn(
            `⚠️ [BrowserVisualAnalysis] Missing agent/session context for analysis (agentId: ${analysisAgentId}, sessionId: ${analysisSessionId}). Skipping helper invocation.`
          );
        } else {
          try {
            const preparedAttachment = await prepareImageAttachment(screenshotPath, {
              initialQuality: 65,
              minQuality: 35,
              qualityStep: 10,
            });

            const analysisAnswer = await analyzeImageAttachment({
              agentId: analysisAgentId,
              sessionId: analysisSessionId,
              query,
              attachmentLabel: title ? `Browser screenshot – ${title}` : 'Browser screenshot',
              attachment: preparedAttachment,
              promptPreamble:
                'You are being invoked via `1p_browser_visual_analysis` to answer a question about a captured browser page.',
              extraContextLines: [
                `URL: ${currentUrl}`,
                `Browser ID: ${browserId}`,
                `Session: ${analysisSessionId}`,
              ],
            });

            content.push({
              type: 'text',
              text: [`🧠 Browser analysis for query:\n${query}`, '', analysisAnswer].join('\n'),
            });
          } catch (analysisError: any) {
            console.error(
              `❌ [BrowserVisualAnalysis] Analysis failed for session ${analysisSessionId}:`,
              analysisError
            );
            content.push({
              type: 'text',
              text: `⚠️ Captured the browser screenshot, but automated analysis failed (${analysisError?.message ?? analysisError}). Review the metadata below or rerun when the helper is available.`,
            });
            analysisFailure = analysisError?.message || String(analysisError);
          }
        }
      }

      content.push({
        type: 'text',
        text: summary,
      });

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'visual_analysis',
          visualTarget: 'browser',
          browserId,
          sessionId,
          url: currentUrl,
          title,
          screenshotPath,
          sessionAssetUri,
          query,
          analysisFailure,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
        skipAutomaticCapture: true, // We already captured
      };
    } catch (error) {
      console.error(`❌ [BrowserVisualAnalysis] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error capturing browser screenshot: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'visual_analysis',
          visualTarget: 'browser',
          browserId,
          agentId: args.agentId || context?.agentId,
          query,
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
