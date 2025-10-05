import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Stop Recording tool - stops video recording of browser session
 */
@injectable()
export class StopRecordingTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_stop_recording';
  }

  get name(): string {
    return '1p_browser_stop_recording';
  }

  get description(): string {
    return 'Stop video recording of browser session and save the recorded video file. The video will contain all browser interactions and page changes since recording started.';
  }

  get shortDescription(): string {
    return 'Stop video recording and save file';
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
        throw new Error('Agent ID is required via MCP context to stop recording.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const sessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
      if (!sessionId) {
        throw new Error('No active browser session found to stop recording. Use start_recording first.');
      }

      console.log(`🛑 [StopRecording] Stopping video recording for session: ${sessionId}`);

      // Stop video recording
      const recordingInfo = await this.browserService.stopVideoRecording(sessionId);

      if (!recordingInfo || !recordingInfo.recordingPath) {
        return {
          content: [{
            type: 'text',
            text: `⚠️ No active recording found for session: ${sessionId}

Please start recording first using the \`start_recording\` tool before attempting to stop recording.`
          }],
          isError: false,
          _meta: {
            sessionId,
            wasRecording: false
          }
        };
      }

      const duration = recordingInfo.startTime
        ? Date.now() - recordingInfo.startTime
        : 0;
      const durationText = duration > 0
        ? `${Math.round(duration / 1000)} seconds`
        : 'unknown duration';

      return {
        content: [{
          type: 'text',
          text: `✅ Video recording stopped successfully!

**Session**: ${sessionId}
**Recording Path**: ${recordingInfo.recordingPath}
**Duration**: ${durationText}
**Stopped At**: ${new Date().toLocaleString()}

The video file has been saved and contains all browser interactions from the recording session. You can now play back the video to review the browser session activities.

**Video File**: \`${recordingInfo.recordingPath.split('/').pop()}\``
        }],
        isError: false,
        _meta: {
          sessionId,
          recordingInfo: {
            isRecording: recordingInfo.isRecording,
            recordingPath: recordingInfo.recordingPath,
            startTime: recordingInfo.startTime
          },
          duration,
          isRecording: false
        }
      };

    } catch (error) {
      console.error(`❌ [StopRecording] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error stopping video recording: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
