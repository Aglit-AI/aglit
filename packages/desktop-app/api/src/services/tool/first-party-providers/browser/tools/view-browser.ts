import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveBrowserStreamId } from '../../../../provider/support/tool-event-service';

const FORMAT_MIME_TYPE: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

@singleton()
export class BrowserViewTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  private async tryReuseLiveStreamFrame(params: {
    agentId?: string;
    sessionId: string;
    browserId: string;
    reason: string;
    currentUrl: string;
    title: string;
  }): Promise<BrowserToolRunResult | null> {
    if (!params.agentId) {
      return null;
    }

    try {
      const streamRepository = container.resolve<StreamStateRepository>(StreamStateRepository);
      const desiredStreamId = deriveBrowserStreamId(params.sessionId, {
        browserId: params.browserId,
      });
      const state = streamRepository.loadState(params.agentId, params.sessionId);

      let resolvedStreamId = desiredStreamId;
      let entry = state?.[desiredStreamId];

      if (!entry) {
        const fallback = Object.entries(state ?? {}).find(
          ([, value]) => (value as any)?.streamType === 'browser'
        );
        if (!fallback) {
          return null;
        }
        resolvedStreamId = fallback[0];
        entry = fallback[1] as any;
      }

      // Get the latest visual frame from the stream
      const entryFrames = Array.isArray(entry?.frames) ? entry.frames : [];
      const lastVisualFrame = entryFrames.filter((f: any) => f.type === 'visual').pop();
      if (!lastVisualFrame || !lastVisualFrame.path) {
        return null;
      }

      const sessionAssetUri = lastVisualFrame.path as string;

      // Resolve local path from session asset URI
      let localPath: string | undefined;
      // Handle both new (aglit-ai://session/) and legacy (aglit-session://) schemes
      const sessionSchemeMatch = sessionAssetUri.match(
        /^aglit-ai:\/\/session\/|^aglit-session:\/\//
      );
      if (sessionSchemeMatch) {
        const relativePath = sessionAssetUri.replace(sessionSchemeMatch[0], '');
        const segments = relativePath.split('/').map((s: string) => decodeURIComponent(s));
        if (segments.length >= 3) {
          const [agentId, sessionId, ...rest] = segments;
          localPath = path.join(
            os.homedir(),
            '.aglit-ai',
            'agents',
            agentId,
            'sessions',
            sessionId,
            ...rest
          );
        }
      }

      const resourceUri = sessionAssetUri;

      if (localPath) {
        try {
          await fs.access(localPath);
        } catch {
          // If the local frame disappeared, fall back to the slower path
          return null;
        }
      }

      const summaryLines = [
        `📸 Browser stream frame reused`,
        `URL: ${params.currentUrl}`,
        `Title: ${params.title}`,
        `Browser ID: ${params.browserId}`,
        `Session: ${params.sessionId}`,
        `Stream ID: ${resolvedStreamId}`,
        resourceUri ? `File: ${resourceUri}` : 'File: (not available)',
        '',
        'Skipped new screenshot capture by reusing the latest live stream frame.',
      ];

      const content: CallToolResult['content'] = [
        {
          type: 'resource_link',
          name: params.title ? `Browser screenshot – ${params.title}` : 'Browser screenshot',
          uri: resourceUri,
          description: 'Latest browser stream frame.',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: sessionAssetUri,
            browserId: params.browserId,
            sessionId: params.sessionId,
            screenshotPath: localPath ?? sessionAssetUri,
            mimeType: 'image/jpeg',
            url: params.currentUrl,
            title: params.title,
            streamId: resolvedStreamId,
            reusedFromLiveStream: true,
          },
        },
        {
          type: 'text',
          text: summaryLines.join('\n'),
        },
      ];

      const toolReason = params.reason || `View browser: ${params.currentUrl}`;

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          visualTarget: 'browser',
          toolReason,
          browserId: params.browserId,
          sessionId: params.sessionId,
          url: params.currentUrl,
          title: params.title,
          screenshotPath: localPath ?? sessionAssetUri ?? resourceUri,
          sessionAssetUri: sessionAssetUri ?? resourceUri,
          streamId: resolvedStreamId,
          reusedFromLiveStream: true,
        },
      };

      return {
        result,
        sessionId: params.sessionId,
        captureUrl: params.currentUrl,
        skipAutomaticCapture: true,
      };
    } catch (error) {
      console.warn('⚠️ [BrowserView] Failed to reuse live stream frame:', error);
      return null;
    }
  }

  get id(): string {
    return 'p1_browser_view';
  }

  get name(): string {
    return 'p1_browser_view';
  }

  get displayName(): string {
    return 'View Browser';
  }

  get description(): string {
    return 'Capture a fast browser screenshot (reuses live stream frame when available). Use this for quick visual verification without launching a new capture.';
  }

  get shortDescription(): string {
    return 'Browser screenshot (fast)';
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
      required: [],
    };
  }

  validateArgs(_args: any): void {
    // No required args - reason is optional
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const browserId = this.getBrowserId(args, context);
    let sessionId: string | undefined;
    const reason: string = extractReasonFromArgs(args, 'Browser screenshot requested');

    try {
      const agentId = this.resolveAgentId(args, context);
      const contextSessionId = context?.sessionId || 'default';

      // Check if this is an OSA session (no-sandbox on macOS)
      if (this.isOSASession(agentId, contextSessionId, browserId)) {
        return this.executeViewWithOSA(args, context, agentId, browserId, contextSessionId, reason);
      }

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

      // Try to reuse the latest live stream frame to avoid expensive screenshot captures
      let title = await session.page.title();
      let currentUrl = session.page.url();
      const reused = await this.tryReuseLiveStreamFrame({
        agentId,
        sessionId,
        browserId,
        reason,
        currentUrl,
        title,
      });
      if (reused) {
        return reused;
      }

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
      title = await session.page.title();
      currentUrl = session.page.url();

      console.log(`✅ [BrowserView] Screenshot captured successfully`);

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
      summaryLines.push(
        '',
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset path for full fidelity.'
      );
      const summary = summaryLines.join('\n');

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

      content.push({
        type: 'text',
        text: summary,
      });

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          visualTarget: 'browser',
          toolReason: reason || `View browser: ${currentUrl}`,
          browserId,
          sessionId,
          url: currentUrl,
          title,
          screenshotPath,
          sessionAssetUri,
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

  /**
   * Try to reuse the OSA browser's live stream frame instead of capturing a new screenshot.
   * OSA browser live streams have streamIds like "sessionId:browser:osa-{timestamp}"
   */
  private async tryReuseOSALiveStreamFrame(params: {
    agentId: string;
    sessionId: string;
    browserId: string;
    reason: string;
  }): Promise<BrowserToolRunResult | null> {
    try {
      const streamRepository = container.resolve<StreamStateRepository>(StreamStateRepository);
      const state = streamRepository.loadState(params.agentId, params.sessionId);
      if (!state) return null;

      // Find the OSA browser stream (streamId contains ":browser:osa-")
      const osaStreamEntry = Object.entries(state).find(([streamId]) =>
        streamId.includes(':browser:osa-')
      );
      if (!osaStreamEntry) return null;

      const [streamId, entry] = osaStreamEntry;
      const entryFrames = Array.isArray((entry as any)?.frames) ? (entry as any).frames : [];
      const lastVisualFrame = entryFrames.filter((f: any) => f.type === 'visual').pop();
      if (!lastVisualFrame?.path) return null;

      const sessionAssetUri = lastVisualFrame.path as string;

      // Resolve local path from session asset URI
      let localPath: string | undefined;
      const sessionSchemeMatch = sessionAssetUri.match(
        /^aglit-ai:\/\/session\/|^aglit-session:\/\//
      );
      if (sessionSchemeMatch) {
        const relativePath = sessionAssetUri.replace(sessionSchemeMatch[0], '');
        const segments = relativePath.split('/').map((s: string) => decodeURIComponent(s));
        if (segments.length >= 3) {
          const [agentIdPart, sessionIdPart, ...rest] = segments;
          localPath = path.join(
            os.homedir(),
            '.aglit-ai',
            'agents',
            agentIdPart,
            'sessions',
            sessionIdPart,
            ...rest
          );
        }
      }

      if (localPath) {
        try {
          await fs.access(localPath);
        } catch {
          return null; // Frame file doesn't exist
        }
      }

      // Get page info from OSA browser
      const pageInfo = await this.browserService.getPageInfo(params.sessionId);

      const summaryLines = [
        `📸 Browser stream frame reused (OSA)`,
        `URL: ${pageInfo.url}`,
        `Title: ${pageInfo.title}`,
        `Browser ID: ${params.browserId}`,
        `Session: ${params.sessionId}`,
        `Stream ID: ${streamId}`,
        sessionAssetUri ? `File: ${sessionAssetUri}` : 'File: (not available)',
        '',
        'Reused latest live stream frame instead of capturing new screenshot.',
      ];

      const content: CallToolResult['content'] = [
        {
          type: 'resource_link',
          name: pageInfo.title ? `Browser screenshot – ${pageInfo.title}` : 'Browser screenshot',
          uri: sessionAssetUri,
          description: 'Latest OSA browser stream frame.',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri,
            browserId: params.browserId,
            sessionId: params.sessionId,
            screenshotPath: localPath ?? sessionAssetUri,
            mimeType: 'image/jpeg',
            url: pageInfo.url,
            title: pageInfo.title,
            streamId,
            reusedFromLiveStream: true,
            mode: 'osa',
          },
        },
        {
          type: 'text',
          text: summaryLines.join('\n'),
        },
      ];

      const toolReason = params.reason || `View browser: ${pageInfo.url}`;

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          action: 'view_browser',
          visualTarget: 'browser',
          toolReason,
          browserId: params.browserId,
          sessionId: params.sessionId,
          url: pageInfo.url,
          title: pageInfo.title,
          screenshotPath: localPath ?? sessionAssetUri,
          sessionAssetUri,
          streamId,
          reusedFromLiveStream: true,
          mode: 'osa',
        },
      };

      console.log(`📸 [BrowserView] Reused OSA live stream frame for session: ${params.sessionId}`);

      return {
        result,
        sessionId: params.sessionId,
        captureUrl: pageInfo.url,
        skipAutomaticCapture: true,
      };
    } catch (error) {
      console.warn('⚠️ [BrowserView] Failed to reuse OSA live stream frame:', error);
      return null;
    }
  }

  /**
   * Execute view using OSA (AppleScript) browser for no-sandbox sessions on macOS
   */
  private async executeViewWithOSA(
    args: any,
    context: ToolExecutionContext | undefined,
    agentId: string,
    browserId: string,
    sessionId: string,
    reason: string
  ): Promise<BrowserToolRunResult> {
    console.log(`🍎 [BrowserView] Using OSA browser for screenshot (session: ${sessionId})`);

    // First try to reuse the OSA browser's live stream frame (much faster)
    const reused = await this.tryReuseOSALiveStreamFrame({
      agentId,
      sessionId,
      browserId,
      reason,
    });
    if (reused) {
      return reused;
    }

    // Fall back to capturing a new screenshot
    console.log(`📸 [BrowserView] No OSA live stream frame available, capturing new screenshot`);

    // Create temp path for screenshot
    const tempDir = path.join(os.tmpdir(), 'aglit-osa-screenshots');
    await fs.mkdir(tempDir, { recursive: true });
    const screenshotPath = path.join(tempDir, `osa-screenshot-${Date.now()}.png`);

    const screenshotResult = await this.browserService.screenshot(sessionId, screenshotPath, {
      allowFocus: true,
    });

    if (!screenshotResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `OSA screenshot failed: ${screenshotResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_browser',
          browserId,
          agentId,
          mode: 'osa',
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    // Get page info
    const pageInfo = await this.browserService.getPageInfo(sessionId);

    let fileSizeLabel = 'unknown size';
    try {
      const stats = await fs.stat(screenshotPath);
      const kilobytes = stats.size / 1024;
      fileSizeLabel = `${kilobytes.toFixed(1)} KB`;
    } catch {
      // Best effort only
    }

    const mimeType = 'image/png';

    const summaryLines = [
      `📸 Browser screenshot captured`,
      `URL: ${pageInfo.url}`,
      `Title: ${pageInfo.title}`,
      `Browser ID: ${browserId}`,
      `Session: ${sessionId}`,
      `Size: ${fileSizeLabel}`,
      `File: ${screenshotPath}`,
      '',
      'Mode: OSA (AppleScript)',
    ];
    const summary = summaryLines.join('\n');

    const content: CallToolResult['content'] = [
      {
        type: 'resource_link',
        name: pageInfo.title ? `Browser screenshot – ${pageInfo.title}` : 'Browser screenshot',
        uri: screenshotPath,
        description: 'Captured browser screenshot for visual inspection.',
        _meta: {
          'x-type-subtype': 'image',
          browserId,
          sessionId,
          screenshotPath,
          mimeType,
          url: pageInfo.url,
          title: pageInfo.title,
          mode: 'osa',
        },
      },
      {
        type: 'text',
        text: summary,
      },
    ];

    const result: CallToolResult = {
      content,
      isError: false,
      _meta: {
        action: 'view_browser',
        visualTarget: 'browser',
        toolReason: reason || `View browser: ${pageInfo.url}`,
        browserId,
        sessionId,
        url: pageInfo.url,
        title: pageInfo.title,
        screenshotPath,
        mode: 'osa',
      },
    };

    return {
      result,
      sessionId,
      captureUrl: pageInfo.url,
      skipAutomaticCapture: true,
    };
  }
}
