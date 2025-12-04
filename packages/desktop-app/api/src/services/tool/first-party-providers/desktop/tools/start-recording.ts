import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { spawn } from 'child_process';
import * as path from 'path';
import * as os from 'os';

/**
 * Start Recording tool - starts screen recording
 */
export class StartRecordingTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_start_recording';
  }

  get name(): string {
    return 'p1_desktop_start_recording';
  }

  get displayName(): string {
    return 'Start Desktop Recording';
  }

  get description(): string {
    return 'Start recording the screen. Use stop_recording to end the recording and save the video file. Recording continues until stopped.';
  }

  get shortDescription(): string {
    return 'Start screen recording';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        display: {
          type: 'number',
          description: 'Which display to record: 1 for primary, 2 for secondary, etc. (default: 1)',
          default: 1,
        },
        filename: {
          type: 'string',
          description:
            'Custom filename (without extension). If not provided, a timestamped name will be used',
        },
        sessionId: {
          type: 'string',
          description:
            'Session ID to associate this recording with (usually provided automatically)',
        },
      },
    };
  }

  validateArgs(args: any): void {
    if (args.display !== undefined) {
      const displayNum = parseInt(args.display);
      if (isNaN(displayNum) || displayNum < 1) {
        throw new Error('display must be a positive number');
      }
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOS();

      // Validate arguments
      this.validateArgs(args);

      const display = args.display || 1;
      const customFilename = args.filename;
      const sessionId = args.sessionId || context?.sessionId || 'default';
      const agentId = context?.agentId;

      // Check if already recording for this session
      const existingRecording = this.desktopService.getRecording(sessionId);
      if (existingRecording) {
        return this.formatErrorResult(
          'A recording is already in progress for this session. Use stop_recording to end it first.',
          { sessionId, existingRecording }
        );
      }

      console.log(`🎥 [StartRecording] Starting screen recording (display: ${display})`);

      // Generate filename
      const filename = customFilename
        ? `${customFilename}.${DEFAULT_PATHS.RECORDING_EXTENSION}`
        : this.generateTimestampedFilename(
            DEFAULT_PATHS.RECORDING_PREFIX,
            DEFAULT_PATHS.RECORDING_EXTENSION
          );

      // Save to desktop folder for easy access
      const desktopPath = path.join(os.homedir(), 'Desktop');
      const outputPath = path.join(desktopPath, filename);

      // Start recording using spawn (non-blocking)
      const args_array = ['-v', '-D', display.toString(), outputPath];

      console.log(`🔍 [StartRecording] Command: screencapture ${args_array.join(' ')}`);

      const recordingProcess = spawn('screencapture', args_array, {
        detached: false,
        stdio: 'ignore',
      });

      if (!recordingProcess.pid) {
        throw new Error('Failed to start recording process');
      }

      // Register recording in service
      this.desktopService.registerRecording(sessionId, {
        sessionId,
        pid: recordingProcess.pid,
        startTime: Date.now(),
        outputPath,
        display,
      });

      // Register session start in history if we have agentId
      if (agentId) {
        try {
          this.desktopService.registerSessionStart(
            sessionId,
            agentId,
            undefined,
            undefined,
            display
          );
        } catch (historyError: any) {
          console.warn(`⚠️ [StartRecording] Failed to register session start:`, historyError);
          // Continue even if history fails
        }
      }

      console.log(`✅ [StartRecording] Recording started (PID: ${recordingProcess.pid})`);

      this.desktopService.boostCaptureRateForRecording(display);

      return this.formatSuccessResult(
        `Screen recording started!\n\n` +
          `**Display:** ${display}\n` +
          `**Output:** ${outputPath}\n` +
          `**Status:** Recording in progress...\n\n` +
          `Use \`stop_recording\` to end the recording and save the video file.`,
        {
          recording: true,
          sessionId,
          pid: recordingProcess.pid,
          outputPath,
          display,
          startTime: new Date().toISOString(),
          agentId,
        },
        {
          action: 'start_recording',
          isRecording: true,
          desktopStreamMode: 'display',
          desktopStreamDisplayIds: [display],
          desktopStreamLabel: `Display ${display}`,
          desktopAppleBundleId: `desktop.display.${display}`,
        }
      );
    } catch (error: any) {
      console.error(`❌ [StartRecording] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.RECORDING_FAILED, {
        display: args.display,
        sessionId: args.sessionId,
      });
    }
  }
}
