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

  validateArgs(args: any): void {
    if (args.display !== undefined) {
      const displayNum = parseInt(args.display);
      if (isNaN(displayNum) || displayNum < 1) {
        throw new Error('display must be a positive number');
      }
    }
    if (
      args.captureMicrophoneAudio !== undefined &&
      typeof args.captureMicrophoneAudio !== 'boolean'
    ) {
      throw new Error('captureMicrophoneAudio must be a boolean');
    }
    if (args.captureSpeakerAudio !== undefined && typeof args.captureSpeakerAudio !== 'boolean') {
      throw new Error('captureSpeakerAudio must be a boolean');
    }
    if (args.audioDeviceId !== undefined) {
      const audioDeviceId = Number.parseInt(String(args.audioDeviceId), 10);
      if (!Number.isFinite(audioDeviceId) || audioDeviceId < 1) {
        throw new Error('audioDeviceId must be a positive number');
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
      const captureMicrophoneAudio = args.captureMicrophoneAudio !== false;
      const captureSpeakerAudio = args.captureSpeakerAudio !== false;
      const audioDeviceId =
        args.audioDeviceId !== undefined
          ? Number.parseInt(String(args.audioDeviceId), 10)
          : undefined;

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

      // Save to session folder when available, fallback to Desktop
      const sessionFolder = agentId
        ? this.desktopService.getSessionFolderPath(sessionId, agentId)
        : null;
      const baseFolder = sessionFolder ?? path.join(os.homedir(), 'Desktop');
      const outputPath = path.join(baseFolder, filename);

      // Start recording using spawn (non-blocking)
      const buildArgs = (audioFlag?: string): string[] => {
        const argsArray = ['-v', '-D', display.toString()];
        if (audioFlag) {
          argsArray.push(audioFlag);
        }
        argsArray.push(outputPath);
        return argsArray;
      };
      const wantsAudio = captureMicrophoneAudio || captureSpeakerAudio;
      const audioFlag = wantsAudio ? (audioDeviceId ? `-G${audioDeviceId}` : '-g') : undefined;

      console.log(`🔍 [StartRecording] Command: screencapture ${buildArgs(audioFlag).join(' ')}`);

      const spawnRecording = (argsArray: string[]) =>
        spawn('screencapture', argsArray, {
          detached: false,
          stdio: 'ignore',
        });

      const ensureProcessAlive = async (
        processHandle: ReturnType<typeof spawn>,
        timeoutMs: number
      ): Promise<boolean> => {
        await new Promise(resolve => setTimeout(resolve, timeoutMs));
        return processHandle.exitCode === null;
      };

      let recordingProcess = spawnRecording(buildArgs(audioFlag));
      let audioEnabled = Boolean(audioFlag);
      let audioFallbackReason: string | undefined;

      if (!recordingProcess.pid) {
        throw new Error('Failed to start recording process');
      }

      if (audioFlag && !(await ensureProcessAlive(recordingProcess, 300))) {
        audioFallbackReason = 'Audio capture failed to start; continuing without audio.';
        recordingProcess = spawnRecording(buildArgs(undefined));
        audioEnabled = false;
        if (!recordingProcess.pid || !(await ensureProcessAlive(recordingProcess, 300))) {
          throw new Error('Failed to start recording process');
        }
      }

      const audioSummary = audioEnabled
        ? audioDeviceId
          ? `Device ${audioDeviceId}`
          : 'Default input'
        : 'Off';

      const audioInfo = {
        captureMicrophoneAudio,
        captureSpeakerAudio,
        audioDeviceId,
        audioEnabled,
        audioFallbackReason,
      };

      // Register recording in service
      this.desktopService.registerRecording(sessionId, {
        sessionId,
        pid: recordingProcess.pid,
        startTime: Date.now(),
        outputPath,
        display,
        audio: audioInfo,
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
          `**Audio:** ${audioSummary}\n` +
          `**Status:** Recording in progress...\n\n` +
          `Use \`stop_recording\` to end the recording and save the video file.` +
          (audioFallbackReason ? `\n\nNote: ${audioFallbackReason}` : ''),
        {
          recording: true,
          sessionId,
          pid: recordingProcess.pid,
          recordingId: recordingProcess.pid,
          outputPath,
          display,
          startTime: new Date().toISOString(),
          agentId,
          audio: audioInfo,
        },
        {
          action: 'start_recording',
          isRecording: true,
          desktopStreamMode: 'display',
          desktopStreamDisplayIds: [display],
          desktopStreamLabel: `Display ${display}`,
          desktopAppleBundleId: `desktop.display.${display}`,
          audio: audioInfo,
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
