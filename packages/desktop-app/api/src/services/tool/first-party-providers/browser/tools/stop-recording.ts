import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Stop Recording tool - stops video recording of browser session
 */
@injectable()
export class StopRecordingTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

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
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default'
        }
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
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
      sessionId = this.browserService.resolveSessionIdForAgent(
        agentId,
        context?.sessionId,
        browserId
      );
      if (!sessionId) {
        throw new Error(
          `No active browser session found for browserId "${browserId}" to stop recording. Use start_recording first.`
        );
      }

      console.log(
        `🛑 [StopRecording] Stopping video recording for session: ${sessionId} (browserId: ${browserId})`
      );

      // Stop video recording
      const recordingInfo = await this.browserService.stopScreenRecording(sessionId, agentId);

      if (!recordingInfo || !recordingInfo.recordingPath) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `⚠️ No active recording found for session: ${sessionId}

Please start recording first using the \`start_recording\` tool before attempting to stop recording.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            browserId,
            wasRecording: false,
          },
        };
        return {
          result,
          sessionId,
          skipAutomaticCapture: true,
        };
      }

      const recordingAssetPath =
        this.browserService.toSessionAssetUri(recordingInfo.recordingPath) ??
        this.browserService.toSharedPath(recordingInfo.recordingPath) ??
        recordingInfo.recordingPath;

      const contents: NonNullable<CallToolResult['content']> = [
        {
          type: 'text',
          text: `✅ Video recording stopped successfully!

**Session**: ${sessionId}
**Browser ID**: ${browserId}
**Recording Path**: ${recordingAssetPath}
**Stopped At**: ${new Date().toLocaleString()}

The video file has been saved and contains all browser interactions from the recording session. You can now play back the video to review the browser session activities.

**Video File**: \`${path.basename(recordingInfo.recordingPath)}\``,
        },
      ];

      try {
        const videoBuffer = await fs.promises.readFile(recordingInfo.recordingPath);
        const ext = path.extname(recordingInfo.recordingPath).toLowerCase();
        const mimeType =
          ext === '.mp4' ? 'video/mp4' : ext === '.mov' ? 'video/quicktime' : 'video/webm';

        contents.push({
          type: 'resource',
          resource: {
            uri: recordingAssetPath,
            mimeType,
            blob: videoBuffer.toString('base64'),
          },
          _meta: {
            sessionId,
            browserId,
            source: 'browser_recording',
            recordingPath: recordingAssetPath,
            hostRecordingPath: recordingInfo.recordingPath,
          },
        } as const);
      } catch (error) {
        console.warn('⚠️ [StopRecording] Failed to attach recording preview:', error);
      }

      const result: CallToolResult = {
        content: contents,
        isError: false,
        _meta: {
          sessionId,
          browserId,
          recordingPath: recordingAssetPath,
          thumbnailPath: recordingInfo.thumbnailPath,
          isRecording: false,
        },
      };
      return {
        result,
        sessionId,
        captureUrl: (() => {
          try {
            const session = this.browserService.getSession(sessionId!);
            return session?.page.url();
          } catch {
            return undefined;
          }
        })(),
      };
    } catch (error) {
      console.error(`❌ [StopRecording] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error stopping video recording: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'stop_recording',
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
