import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Start Recording tool - starts video recording of browser session
 */
@singleton()
export class StartRecordingTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_start_recording';
  }

  get name(): string {
    return 'p1_browser_start_recording';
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
    // sessionId is optional, will use default if not provided
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;
    const browserId = this.getBrowserId(args, context);

    try {
      const agentId = this.resolveAgentId(args, context);
      const requestedSessionId = context?.sessionId;
      const resolvedSessionId = this.browserService.resolveSessionIdForAgent(
        agentId,
        requestedSessionId,
        browserId
      );
      sessionId = resolvedSessionId || this.browserService.generateSessionId();

      console.log(
        `🎥 [StartRecording] Starting video recording for session: ${sessionId} (browserId: ${browserId})`
      );

      // Get or create session
      const session = await this.browserService.getOrCreateSession(
        sessionId,
        {
          browserProfileId: args.browserProfileId,
        },
        agentId,
        browserId
      );

      // Start video recording
      await this.browserService.startScreenRecording(sessionId, agentId);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🎥 Screen recording started successfully!

**Session**: ${sessionId}
**Browser ID**: ${browserId}

The browser session is now being recorded. All interactions, page changes, and animations will be captured in the video file. Use \`stop_recording\` to stop recording and save the video.

**Note**: Recording uses macOS screencapture and runs in a separate process.`,
          },
        ],
        isError: false,
        _meta: {
          action: 'start_recording',
          sessionId,
          browserId,
          isRecording: true,
        },
      };
      return {
        result,
        sessionId,
        captureUrl: session.page.url(),
      };
    } catch (error) {
      console.error(`❌ [StartRecording] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error starting video recording: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'start_recording',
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
