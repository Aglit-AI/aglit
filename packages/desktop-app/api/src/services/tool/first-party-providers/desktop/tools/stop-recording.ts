import {
  CallToolResult,
  type LiveStream,
  type VisualFrame,
  WELL_KNOWN_APP_IDS,
} from '@aglit-ai/types';
import { container } from 'tsyringe';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import * as fs from 'fs';
import * as path from 'path';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';

/**
 * Stop Recording tool - stops active screen recording
 */
export class StopRecordingTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_stop_recording';
  }

  get name(): string {
    return 'p1_desktop_stop_recording';
  }

  get displayName(): string {
    return 'Stop Desktop Recording';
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

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || context?.sessionId || 'default';
      const agentId = context?.agentId;

      // Get active recording for this session
      const recording = this.desktopService.getRecording(sessionId);
      if (!recording) {
        return this.formatErrorResult(ERROR_MESSAGES.NO_ACTIVE_RECORDING, { sessionId });
      }

      console.log(`⏹️  [StopRecording] Stopping recording (PID: ${recording.pid})`);

      // Stop the recording process
      await this.desktopService.stopRecording(recording);

      // The recording process can exit slightly before the output file is visible on disk.
      // Wait briefly so we don't return a non-existent path/asset URI.
      const waitForFile = async (
        filePath: string,
        options: { timeoutMs: number; minBytes?: number } = { timeoutMs: 2000 }
      ): Promise<boolean> => {
        const minBytes = typeof options.minBytes === 'number' ? options.minBytes : 1;
        const deadline = Date.now() + Math.max(0, options.timeoutMs);
        while (Date.now() <= deadline) {
          try {
            if (fs.existsSync(filePath)) {
              const size = fs.statSync(filePath).size;
              if (size >= minBytes) {
                return true;
              }
            }
          } catch {
            // ignore transient fs errors while the file is being finalized
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
      };

      if (process.platform === 'win32') {
        await new Promise(resolve => setTimeout(resolve, 500));
        try {
          if (fs.existsSync(recording.outputPath)) {
            const size = fs.statSync(recording.outputPath).size;
            if (size < 1024) {
              this.desktopService.removeRecording(sessionId);
              return this.formatErrorResult(
                'Screen recording failed to capture video frames. Make sure Aglit AI is running in an interactive desktop session (not via SSH/session 0) and try again.',
                { sessionId, outputPath: recording.outputPath, sizeBytes: size }
              );
            }
          }
        } catch (error) {
          console.warn('âš ï¸ [StopRecording] Failed to validate recording size:', error);
        }
      }

      // Calculate duration
      const duration = Date.now() - recording.startTime;
      const durationSeconds = Math.round(duration / 1000);
      const durationMinutes = Math.floor(durationSeconds / 60);
      const remainingSeconds = durationSeconds % 60;
      const durationStr =
        durationMinutes > 0 ? `${durationMinutes}m ${remainingSeconds}s` : `${durationSeconds}s`;

      // Move video to session folder and generate thumbnail if we have agentId
      let finalVideoPath = recording.outputPath;
      let videoUri: string | undefined;
      let thumbnailUri: string | undefined;

      if (agentId) {
        try {
          // Create session folder
          const sessionFolder = this.desktopService.getSessionFolderPath(sessionId, agentId);
          const videoFilename = path.basename(recording.outputPath);
          const sessionVideoPath = path.join(sessionFolder, videoFilename);
          const resolvedOutputPath = path.resolve(recording.outputPath);
          const resolvedSessionFolder = path.resolve(sessionFolder);
          const resolvedSessionVideoPath = path.resolve(sessionVideoPath);
          const outputInSessionFolder =
            resolvedOutputPath === resolvedSessionVideoPath ||
            resolvedOutputPath.startsWith(`${resolvedSessionFolder}${path.sep}`);

          // Move video from Desktop to session folder when needed
          if (outputInSessionFolder) {
            const exists = await waitForFile(recording.outputPath, {
              timeoutMs: 2000,
              minBytes: 1,
            });
            if (!exists) {
              this.desktopService.removeRecording(sessionId);
              return this.formatErrorResult(
                'Screen recording completed but the video file was not found on disk. Please try again.',
                { sessionId, outputPath: recording.outputPath }
              );
            }
            finalVideoPath = recording.outputPath;
            videoUri = this.desktopService.generateSessionAssetUri(
              sessionId,
              agentId,
              videoFilename
            );
            console.log(`📁 [StopRecording] Video already in session folder: ${finalVideoPath}`);
          } else if (fs.existsSync(recording.outputPath)) {
            await fs.promises.copyFile(recording.outputPath, sessionVideoPath);
            await fs.promises.unlink(recording.outputPath);
            const exists = await waitForFile(sessionVideoPath, { timeoutMs: 2000, minBytes: 1 });
            if (!exists) {
              this.desktopService.removeRecording(sessionId);
              return this.formatErrorResult(
                'Screen recording completed but the video file could not be moved into the session folder. Please try again.',
                { sessionId, outputPath: recording.outputPath, sessionVideoPath }
              );
            }
            finalVideoPath = sessionVideoPath;
            videoUri = this.desktopService.generateSessionAssetUri(
              sessionId,
              agentId,
              videoFilename
            );
            console.log(`📁 [StopRecording] Moved video to session folder: ${sessionVideoPath}`);
          } else {
            const exists = await waitForFile(recording.outputPath, {
              timeoutMs: 2000,
              minBytes: 1,
            });
            if (!exists) {
              this.desktopService.removeRecording(sessionId);
              return this.formatErrorResult(
                'Screen recording completed but the video file was not found on disk. Please try again.',
                { sessionId, outputPath: recording.outputPath }
              );
            }
          }

          // Generate thumbnail
          const thumbnailFilename = videoFilename.replace(/\.[^.]+$/, '-thumbnail.png');
          const thumbnailPath = path.join(sessionFolder, thumbnailFilename);
          const thumbnailGenerated = await this.desktopService.generateThumbnail(
            finalVideoPath,
            thumbnailPath
          );

          if (thumbnailGenerated) {
            thumbnailUri = this.desktopService.generateSessionAssetUri(
              sessionId,
              agentId,
              thumbnailFilename
            );
            console.log(`🖼️  [StopRecording] Generated thumbnail: ${thumbnailPath}`);
          }

          // Save to session history
          this.desktopService.finalizeSession(
            sessionId,
            agentId,
            videoUri || finalVideoPath,
            thumbnailUri,
            'ended'
          );
        } catch (historyError: any) {
          console.warn(`⚠️ [StopRecording] Failed to process session:`, historyError);
          // Continue even if processing fails
        }
      }

      // Remove from tracking
      this.desktopService.removeRecording(sessionId);
      const displayId: string | number = recording.display ?? 'primary';
      this.desktopService.restoreDefaultCaptureRate(displayId);

      console.log(`✅ [StopRecording] Recording stopped and saved to: ${finalVideoPath}`);

      const savedLocation =
        agentId && videoUri ? 'session folder (accessible via session assets)' : 'Desktop';

      const recordingUri = videoUri ?? finalVideoPath;
      const metadata = {
        action: 'stop_recording',
        recordingPath: recordingUri,
        sessionAssetUri: videoUri ?? undefined,
        thumbnailPath: thumbnailUri ?? undefined,
        durationMs: durationSeconds * 1000,
        desktopStreamMode: 'display',
        desktopStreamDisplayIds: [displayId],
        desktopStreamLabel: `Display ${displayId} Recording`,
        desktopAppleBundleId: `desktop.display.${displayId}`,
        streamKind: 'video',
        streamLabel: `Display ${recording.display} Recording`,
        audio: recording.audio,
      };

      const result = this.formatSuccessResult(
        `Screen recording stopped and saved!\n\n` +
          `**Duration:** ${durationStr}\n` +
          `**Display:** ${displayId}\n` +
          `**Saved to:** ${savedLocation}\n` +
          (videoUri ? `**Video:** ${videoUri}\n` : '') +
          (thumbnailUri ? `**Thumbnail:** ${thumbnailUri}\n` : '') +
          `\nThe recording has been saved${agentId ? ' to the session folder' : ' to your Desktop'}.`,
        {
          outputPath: finalVideoPath,
          videoUri,
          thumbnailUri,
          duration: durationSeconds,
          durationFormatted: durationStr,
          display: displayId,
          startTime: new Date(recording.startTime).toISOString(),
          endTime: new Date().toISOString(),
          sessionId,
          agentId,
          audio: recording.audio,
        },
        metadata
      );

      // Add video asset to content if we have a URI
      if (recordingUri && Array.isArray(result.content)) {
        result.content.push({
          type: 'resource_link',
          name: 'Desktop Recording',
          uri: recordingUri,
          description: `Screen recording (${durationStr})`,
          _meta: {
            sessionAssetUri: videoUri ?? undefined,
            recordingPath: recordingUri,
            thumbnailPath: thumbnailUri ?? undefined,
            mimeType: 'video/mp4',
          },
        } as any);
      }

      // Also publish a file live stream so the stream dock renders a playable preview.
      if (agentId && sessionId && recordingUri) {
        try {
          const now = Date.now();
          const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');
          const streamId = sanitizeForPath(
            `recording-${path.basename(recordingUri)}-${now.toString(36)}`
          );
          const frame: VisualFrame = { type: 'visual', path: recordingUri, timestamp: now };
          const snapshot: LiveStream = {
            streamId,
            sessionId,
            agentId,
            appId: WELL_KNOWN_APP_IDS.FILE,
            appName: 'Recording',
            windowId: recordingUri,
            windowName: path.basename(recordingUri),
            timestamp: now,
            updatedAt: now,
            status: 'ended',
            frames: [frame],
          };
          const liveStream = container.resolve(LiveStreamControllerService);
          await liveStream.publishEvent(agentId, sessionId, snapshot);
          await liveStream.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId,
            streamType: 'file',
            snapshot,
          });
        } catch (error) {
          console.warn('[StopRecording] Failed to publish recording live stream:', error);
        }
      }

      return result;
    } catch (error: any) {
      console.error(`❌ [StopRecording] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.STOP_RECORDING_FAILED, {
        sessionId: args.sessionId,
      });
    }
  }
}
