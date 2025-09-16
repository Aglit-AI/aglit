import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import { BaseBrowserTool } from '../base-browser-tool.js';
import * as path from 'path';
import * as fs from 'fs';

export class EndRecordTool extends BaseBrowserTool {
  get id(): string {
    return 'end_record';
  }

  get name(): string {
    return 'End Screen Recording';
  }

  get description(): string {
    return 'Stop recording the browser screen and save the WebM video file. Returns the path to the saved video.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to stop recording (required)'
        },
        outputPath: {
          type: 'string',
          description: 'Optional custom output path for the video file. If not provided, uses the default recording path.'
        }
      },
      required: ['sessionId']
    };
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    const { sessionId, outputPath } = args;

    console.log(`🛑 [EndRecord] Stopping recording for session: ${sessionId}`);

    // Check if recording is active
    if (!session.videoRecording?.isRecording) {
      return {
        content: [{
          type: 'text',
          text: `❌ Session '${sessionId}' is not currently recording. Use 'start_record' to begin recording first.`
        }],
        isError: true
      };
    }

    try {
      const { recordingPath, startTime, video } = session.videoRecording;

      if (!video) {
        throw new Error('Video object not found in recording session');
      }

      // Calculate recording duration
      const duration = startTime ? Date.now() - startTime : 0;
      const durationSeconds = Math.round(duration / 1000);

      // Close the page to finalize the video
      console.log(`📹 [EndRecord] Finalizing video recording...`);
      await session.page.close();

      // Wait a moment for video to be written
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Determine final video path
      let finalVideoPath = recordingPath;
      if (outputPath) {
        // If custom output path provided, move/copy the video
        const videoPath = await video.path();
        if (fs.existsSync(videoPath)) {
          fs.copyFileSync(videoPath, outputPath);
          finalVideoPath = outputPath;
          console.log(`📁 [EndRecord] Video copied to custom path: ${outputPath}`);
        }
      } else {
        // Use the video's actual path
        finalVideoPath = await video.path();
      }

      // Verify video file exists
      if (!fs.existsSync(finalVideoPath!)) {
        throw new Error(`Video file not found at expected path: ${finalVideoPath}`);
      }

      // Get video file size
      const stats = fs.statSync(finalVideoPath!);
      const fileSizeKB = Math.round(stats.size / 1024);

      // Reset recording state
      session.videoRecording = {
        isRecording: false,
        recordingPath: undefined,
        startTime: undefined
      };

      // Create new page for continued use
      const newPage = await session.context.newPage();
      session.page = newPage;

      console.log(`✅ [EndRecord] Recording completed for session: ${sessionId}`);
      console.log(`📁 [EndRecord] Video saved: ${finalVideoPath} (${fileSizeKB} KB)`);

      return {
        content: [{
          type: 'text',
          text: `🎬 Screen recording completed for session '${sessionId}'\n\nVideo saved to: ${finalVideoPath}\nDuration: ${durationSeconds} seconds\nFile size: ${fileSizeKB} KB\nFormat: WebM\n\nThe recording captured all browser interactions during the session.`
        }],
        isError: false,
        _meta: {
          videoInfo: {
            sessionId,
            videoPath: finalVideoPath,
            duration: durationSeconds,
            fileSizeKB,
            format: 'webm',
            completedAt: Date.now()
          }
        }
      };

    } catch (error) {
      console.error(`❌ [EndRecord] Error stopping recording for session ${sessionId}:`, error);

      // Reset recording state on error
      session.videoRecording = {
        isRecording: false,
        recordingPath: undefined,
        startTime: undefined
      };

      return {
        content: [{
          type: 'text',
          text: `Error stopping recording for session '${sessionId}': ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}