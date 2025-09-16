import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import { BaseBrowserTool } from '../base-browser-tool.js';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';

export class StartRecordTool extends BaseBrowserTool {
  get id(): string {
    return 'start_record';
  }

  get name(): string {
    return 'Start Screen Recording';
  }

  get description(): string {
    return 'Start recording the browser screen. Records all browser interactions as a WebM video file. Use with an existing browser session.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to start recording (required)'
        },
        recordingName: {
          type: 'string',
          description: 'Optional name for the recording file (without extension). If not provided, auto-generates timestamp-based name.'
        },
        videoSize: {
          type: 'object',
          properties: {
            width: { type: 'number', description: 'Video width in pixels' },
            height: { type: 'number', description: 'Video height in pixels' }
          },
          description: 'Optional video size. Defaults to browser viewport size.'
        }
      },
      required: ['sessionId']
    };
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    const { sessionId, recordingName, videoSize } = args;

    console.log(`🎥 [StartRecord] Starting recording for session: ${sessionId}`);

    // Check if already recording
    if (session.videoRecording?.isRecording) {
      return {
        content: [{
          type: 'text',
          text: `❌ Session '${sessionId}' is already recording. Use 'end_record' to stop current recording first.`
        }],
        isError: true
      };
    }

    try {
      // Create recordings directory if it doesn't exist
      const recordingsDir = path.join(os.tmpdir(), 'enterprise-desktop-recordings');
      if (!fs.existsSync(recordingsDir)) {
        fs.mkdirSync(recordingsDir, { recursive: true });
      }

      // Generate recording file name
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = recordingName
        ? `${recordingName}-${timestamp}.webm`
        : `recording-${sessionId}-${timestamp}.webm`;
      const videoPath = path.join(recordingsDir, fileName);

      // Configure video recording on the browser context
      const recordVideo = {
        dir: recordingsDir,
        size: videoSize || undefined
      };

      // Since we can't modify an existing context's recording settings,
      // we'll track the recording state and let the session manager handle it
      if (!session.videoRecording) {
        session.videoRecording = {
          isRecording: false,
          recordingPath: undefined,
          startTime: undefined
        };
      }

      // For existing sessions, we need to create a new context with recording enabled
      // This requires special handling in the session manager
      const currentPage = session.page;
      const currentUrl = currentPage.url();

      // Close current page and create new context with recording
      await currentPage.close();

      // Create new context with video recording
      const newContext = await session.browser!.newContext({
        recordVideo: recordVideo
      });

      // Create new page and navigate to current URL
      const newPage = await newContext.newPage();
      if (currentUrl && currentUrl !== 'about:blank') {
        await newPage.goto(currentUrl, { waitUntil: 'networkidle' });
      }

      // Update session with new context and page
      session.context = newContext;
      session.page = newPage;

      // Update recording state
      session.videoRecording = {
        isRecording: true,
        recordingPath: videoPath,
        startTime: Date.now(),
        video: newPage.video() || undefined
      };

      console.log(`✅ [StartRecord] Recording started for session: ${sessionId}`);
      console.log(`📁 [StartRecord] Video will be saved to: ${videoPath}`);

      return {
        content: [{
          type: 'text',
          text: `🎥 Screen recording started for session '${sessionId}'\n\nRecording file: ${fileName}\nOutput path: ${videoPath}\n\nAll browser interactions will now be recorded to WebM format.`
        }],
        isError: false,
        _meta: {
          recordingInfo: {
            sessionId,
            fileName,
            videoPath,
            startTime: Date.now(),
            isRecording: true
          }
        }
      };

    } catch (error) {
      console.error(`❌ [StartRecord] Error starting recording for session ${sessionId}:`, error);
      return {
        content: [{
          type: 'text',
          text: `Error starting recording for session '${sessionId}': ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}