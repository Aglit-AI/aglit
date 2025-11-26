import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { ScreenVisionService, ScreenVisionPayload } from '../../../../vision/screen-vision-service';

const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

interface ScreenVisionAttachment {
  indexPath: string;
  sessionAssetUri?: string;
  payload: ScreenVisionPayload;
}

@singleton()
export class BrowserViewTool extends BaseBrowserTool {
  private screenVisionService?: ScreenVisionService;

  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  private getVisionService(): ScreenVisionService | null {
    if (this.screenVisionService) {
      return this.screenVisionService;
    }
    try {
      this.screenVisionService = container.resolve(ScreenVisionService);
      return this.screenVisionService;
    } catch (error) {
      console.warn('⚠️ [BrowserView] ScreenVisionService unavailable:', error);
      return null;
    }
  }

  private async generateVisionIndex(params: {
    screenshotPath: string;
    artifactPath: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionAttachment | null> {
    const service = this.getVisionService();
    if (!service || !params.screenshotPath || !params.artifactPath) {
      return null;
    }
    try {
      const result = await service.analyzeScreenshot({
        imagePath: params.screenshotPath,
        outputDir: params.artifactPath,
        metadata: params.metadata,
      });
      if (!result) {
        return null;
      }
      return {
        indexPath: result.indexPath,
        sessionAssetUri: this.browserService.toSessionAssetUri(result.indexPath),
        payload: result.payload,
      };
    } catch (error) {
      console.warn(
        `⚠️ [BrowserView] Failed to generate vision index for ${params.screenshotPath}:`,
        error
      );
      return null;
    }
  }

  get id(): string {
    return 'p1_browser_view';
  }

  get name(): string {
    return 'p1_browser_view';
  }

  get description(): string {
    return 'Capture browser screenshot with visual element detection. Returns structured UI data (index.json) without AI analysis. Use this for fast snapshots when you need page captures and element coordinates but not LLM interpretation.';
  }

  get shortDescription(): string {
    return 'Browser screenshot with element detection';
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
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are capturing this screenshot (e.g. "checking page loaded", "verifying button clicked").',
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
      },
      required: ['reason'],
    };
  }

  validateArgs(args: any): void {
    if (!args?.reason || typeof args.reason !== 'string') {
      throw new Error('reason is required and must be a string');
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

      // Try to get the latest live stream frame first (much faster than capturing a new screenshot)
      let screenshotPath = await this.browserService.getLatestLiveStreamFrame(sessionId);

      if (screenshotPath) {
        console.log(`📸 [BrowserView] Using latest live stream frame for session: ${sessionId}`);
      } else {
        // Fall back to capturing a new screenshot if no live stream frame is available
        console.log(
          `📸 [BrowserView] No live stream frame available, capturing screenshot for session: ${sessionId}`
        );
        screenshotPath = await this.browserService.captureScreenshot(sessionId);
      }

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

      console.log(`✅ [BrowserView] Screenshot captured successfully`);

      // Generate vision index
      const artifactPath = path.dirname(screenshotPath);
      const vision = await this.generateVisionIndex({
        screenshotPath,
        artifactPath,
        metadata: {
          browserId,
          sessionId,
          url: currentUrl,
          title,
        },
      });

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
      if (vision?.indexPath) {
        summaryLines.push(`Elements JSON: ${vision.indexPath}`);
      }
      summaryLines.push(
        '',
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset path for full fidelity.'
      );
      const summary = summaryLines.join('\n');

      const screenshotMeta = {
        browserId,
        sessionId,
        screenshotPath,
        sessionAssetUri,
        url: currentUrl,
        title,
        mimeType,
        vision: vision
          ? {
              indexPath: vision.indexPath,
              sessionAssetUri: vision.sessionAssetUri,
              status: vision.payload.analysisSummary.status,
              elementCount: vision.payload.elements.length,
            }
          : null,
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

      // Add vision index.json resource_link if available
      if (vision?.indexPath && vision?.sessionAssetUri) {
        content.push({
          type: 'resource_link',
          name: 'Vision index (index.json)',
          uri: vision.sessionAssetUri,
          description:
            'Structured UI elements plus OCR text extracted from this browser screenshot.',
          _meta: {
            browserId,
            sessionId,
            url: currentUrl,
            title,
            screenshotPath,
            sessionAssetUri: vision.sessionAssetUri,
            visionIndexPath: vision.indexPath,
            visionSummary: vision.payload.analysisSummary,
            visionElementCount: vision.payload.elements.length,
          },
        });
      }

      content.push({
        type: 'text',
        text: summary,
      });

      const reason: string = args?.reason?.trim() || 'Browser screenshot requested';

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          visualTarget: 'browser',
          reason,
          browserId,
          sessionId,
          url: currentUrl,
          title,
          screenshotPath,
          sessionAssetUri,
          vision: vision
            ? {
                indexPath: vision.indexPath,
                sessionAssetUri: vision.sessionAssetUri,
                status: vision.payload.analysisSummary.status,
                elementCount: vision.payload.elements.length,
              }
            : null,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
        skipAutomaticCapture: true, // We already captured
      };
    } catch (error) {
      console.error(`❌ [BrowserView] Error: ${error}`);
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
          visualTarget: 'browser',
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
