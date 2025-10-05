import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Start Recording tool - starts video recording of browser session
 */
@injectable()
export class StartRecordingTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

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

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required via MCP context to start recording.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const resolvedSessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
      const sessionId = resolvedSessionId || this.browserService.generateSessionId();

      console.log(`🎥 [StartRecording] Starting video recording for session: ${sessionId}`);

      // Get or create session
      const session = await this.browserService.getOrCreateSession(sessionId, {
        // headless: false,  // Commented out - always run in headed mode (recording needs visible browser)
        browserProfileId: args.browserProfileId
      }, agentId);

      // Start video recording
      const recordingInfo = await this.browserService.startVideoRecording(sessionId);

      // Create serializable response (remove non-serializable video object)
      const serializableRecordingInfo = {
        isRecording: recordingInfo.isRecording,
        recordingPath: recordingInfo.recordingPath,
        startTime: recordingInfo.startTime
      };

      return {
        content: [{
          type: 'text',
          text: `🎥 Video recording started successfully!

**Session**: ${sessionId}
**Recording Path**: ${recordingInfo.recordingPath}
**Started At**: ${new Date(recordingInfo.startTime!).toLocaleString()}

The browser session is now being recorded. All interactions, page changes, and animations will be captured in the video file. Use \`stop_recording\` to stop recording and save the video.

**Note**: Recording requires the browser to be in non-headless mode for proper video capture.`
        }],
        isError: false,
        _meta: {
          sessionId,
          recordingInfo: serializableRecordingInfo,
          isRecording: true
        }
      };

    } catch (error) {
      console.error(`❌ [StartRecording] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error starting video recording: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
