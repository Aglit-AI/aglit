import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Start Recording tool - starts video recording of browser session
 */
@injectable()
export class StartRecordingTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_start_recording';
  }

  get name(): string {
    return '1p_browser_start_recording';
  }

  get description(): string {
    return 'Start video recording of browser session activities. Creates a video file that captures all interactions and page changes. Useful for debugging, documentation, or creating tutorials.';
  }

  get shortDescription(): string {
    return 'Start video recording of browser session';
  }

  get categories(): string[] {
    return ['Browser', 'Recording', 'Documentation'];
  }

  get providerId(): string {
    return 'browser';
  }


  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // sessionId is optional, will use default if not provided
  }

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;

    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required via MCP context to start recording.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const resolvedSessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
      sessionId = resolvedSessionId || this.browserService.generateSessionId();

      console.log(`🎥 [StartRecording] Starting video recording for session: ${sessionId}`);

      // Get or create session
      const session = await this.browserService.getOrCreateSession(sessionId, {
        // headless: false,  // Commented out - always run in headed mode (recording needs visible browser)
        browserProfileId: args.browserProfileId
      }, agentId);

      // Start video recording
      const recordingInfo = await this.browserService.startVideoRecording(sessionId);

      const recordingAssetPath =
        this.browserService.toSessionAssetUri(recordingInfo.recordingPath) ??
        this.browserService.toSharedPath(recordingInfo.recordingPath) ??
        recordingInfo.recordingPath;

      // Create serializable response (remove non-serializable video object)
      const serializableRecordingInfo = {
        isRecording: recordingInfo.isRecording,
        recordingPath: recordingAssetPath,
        startTime: recordingInfo.startTime
      };

      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `🎥 Video recording started successfully!

**Session**: ${sessionId}
**Recording Path**: ${recordingAssetPath}
**Started At**: ${new Date(recordingInfo.startTime!).toLocaleString()}

The browser session is now being recorded. All interactions, page changes, and animations will be captured in the video file. Use \`stop_recording\` to stop recording and save the video.

**Note**: Recording requires the browser to be in non-headless mode for proper video capture.`
        }],
        isError: false,
        _meta: {
          sessionId,
          recordingInfo: serializableRecordingInfo,
          hostRecordingPath: recordingInfo.recordingPath,
          isRecording: true
        }
      };
      return {
        result,
        sessionId,
        captureUrl: session.page.url()
      };

    } catch (error) {
      console.error(`❌ [StartRecording] Error: ${error}`);
      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `Error starting video recording: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true
      };
    }
  }
}
