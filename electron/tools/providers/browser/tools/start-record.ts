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

  // Recording setup can take some time, especially for development servers
  get suggestedTimeout(): number {
    return 60000; // 60 seconds for recording setup to allow for retries
  }

  // Recording should definitely run in background
  get supportsBackground(): boolean {
    return true;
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

      // Create new page and navigate to current URL using smart strategy
      const newPage = await newContext.newPage();
      if (currentUrl && currentUrl !== 'about:blank') {
        console.log(`🎥 [StartRecord] Navigating to: ${currentUrl}`);

        // Use environment-aware timeout for this URL
        const environmentTimeout = this.getEnvironmentAwareTimeout(currentUrl, 'record');
        console.log(`⏰ [StartRecord] Using environment-aware timeout: ${environmentTimeout}ms`);

        // Use smart navigation strategy similar to navigate.ts
        const url = new URL(currentUrl);
        const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        const isDevelopmentServer = isLocalhost && (url.port === '5173' || url.port === '3000' || url.port === '8080' || url.port === '4173');

        let strategies: Array<{strategy: 'load' | 'domcontentloaded' | 'networkidle', timeout: number}> = [];

        if (isDevelopmentServer) {
          // Development servers: Use fast progressive strategies with environment-aware timeouts
          const baseTimeout = Math.min(environmentTimeout, 30000); // Cap individual strategy timeouts
          strategies = [
            { strategy: 'domcontentloaded', timeout: Math.max(baseTimeout * 0.25, 6000) },   // Quick first attempt
            { strategy: 'load', timeout: Math.max(baseTimeout * 0.5, 12000) },               // Medium fallback
            { strategy: 'networkidle', timeout: environmentTimeout }                         // Full timeout as last resort
          ];
          console.log(`🚀 [StartRecord] Using progressive strategy for development server`);
        } else if (isLocalhost) {
          const baseTimeout = Math.min(environmentTimeout, 25000);
          strategies = [
            { strategy: 'load', timeout: Math.max(baseTimeout * 0.6, 10000) },
            { strategy: 'networkidle', timeout: environmentTimeout }
          ];
          console.log(`🏠 [StartRecord] Using localhost strategy`);
        } else {
          strategies = [{ strategy: 'networkidle', timeout: environmentTimeout }];
          console.log(`🌍 [StartRecord] Using standard strategy`);
        }

        let navigationSucceeded = false;
        let lastError: Error | null = null;

        for (const {strategy, timeout} of strategies) {
          try {
            console.log(`⏰ [StartRecord] Attempting ${strategy} strategy with ${timeout}ms timeout`);
            await newPage.goto(currentUrl, {
              waitUntil: strategy,
              timeout: timeout
            });
            console.log(`✅ [StartRecord] Successfully navigated using ${strategy} strategy`);
            navigationSucceeded = true;
            break;
          } catch (error) {
            lastError = error as Error;
            console.warn(`⚠️ [StartRecord] ${strategy} strategy failed: ${lastError.message}`);

            // Continue to next strategy if available
            if (strategies.indexOf({strategy, timeout}) < strategies.length - 1) {
              console.log(`🔄 [StartRecord] Trying next strategy...`);
              continue;
            }
          }
        }

        if (!navigationSucceeded) {
          console.error(`❌ [StartRecord] All navigation strategies failed for: ${currentUrl}`);
          // Use enhanced error handling for navigation failures
          return this.handleExecutionError(lastError || new Error('All navigation strategies failed'), {
            url: currentUrl,
            operation: 'record_navigate',
            sessionId: sessionId
          });
        }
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
      // Use enhanced error handling
      return this.handleExecutionError(error, {
        url: session.page?.url(),
        operation: 'record',
        sessionId: sessionId
      });
    }
  }
}