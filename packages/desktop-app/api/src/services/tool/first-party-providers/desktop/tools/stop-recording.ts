import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Stop Recording tool - stops active screen recording
 */
export class StopRecordingTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_stop_recording';
  }

  get name(): string {
    return '1p_desktop_stop_recording';
  }

  get description(): string {
    return 'Stop the active screen recording and save the video file. The recording must have been started with start_recording.';
  }

  get shortDescription(): string {
    return 'Stop screen recording';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Session ID of the recording to stop (usually provided automatically)',
        },
      },
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      const sessionId = args.sessionId || context?.sessionId || 'default';
      const agentId = context?.agentId;

      // Get active recording for this session
      const recording = this.desktopService.getRecording(sessionId);
      if (!recording) {
        return this.formatErrorResult(ERROR_MESSAGES.NO_ACTIVE_RECORDING, { sessionId });
      }

      console.log(`⏹️  [StopRecording] Stopping recording (PID: ${recording.pid})`);

      // Stop the recording process
      await this.desktopService.stopRecording(recording.pid);

      // Calculate duration
      const duration = Date.now() - recording.startTime;
      const durationSeconds = Math.round(duration / 1000);
      const durationMinutes = Math.floor(durationSeconds / 60);
      const remainingSeconds = durationSeconds % 60;
      const durationStr =
        durationMinutes > 0 ? `${durationMinutes}m ${remainingSeconds}s` : `${durationSeconds}s`;

      // Save to session history if we have agentId
      if (agentId) {
        try {
          // For now, use the Desktop path
          // TODO: Move video to session folder and generate thumbnail
          this.desktopService.finalizeSession(
            sessionId,
            agentId,
            recording.outputPath, // Desktop path for now
            undefined, // No thumbnail yet
            'completed'
          );
        } catch (historyError: any) {
          console.warn(`⚠️ [StopRecording] Failed to save session history:`, historyError);
          // Continue even if history fails
        }
      }

      // Remove from tracking
      this.desktopService.removeRecording(sessionId);

      console.log(`✅ [StopRecording] Recording stopped and saved to: ${recording.outputPath}`);

      return this.formatSuccessResult(
        `Screen recording stopped and saved!\n\n` +
          `**Duration:** ${durationStr}\n` +
          `**Display:** ${recording.display}\n` +
          `**Saved to:** ${recording.outputPath}\n\n` +
          `The recording has been saved to your Desktop.`,
        {
          outputPath: recording.outputPath,
          duration: durationSeconds,
          durationFormatted: durationStr,
          display: recording.display,
          startTime: new Date(recording.startTime).toISOString(),
          endTime: new Date().toISOString(),
          sessionId,
          agentId,
        }
      );
    } catch (error: any) {
      console.error(`❌ [StopRecording] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.STOP_RECORDING_FAILED, {
        sessionId: args.sessionId,
      });
    }
  }
}
