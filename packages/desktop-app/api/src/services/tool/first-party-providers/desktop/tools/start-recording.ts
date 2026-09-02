import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { execFile, spawn } from 'child_process';
import * as path from 'path';
import * as os from 'os';
import { promisify } from 'util';
import { PathManager } from '../../../../../utils/path-manager';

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
      // Validate arguments
      this.validateArgs(args);

      const display = args.display ? parseInt(String(args.display), 10) : 1;
      const customFilename = args.filename;
      const sessionId = args.sessionId || context?.sessionId || 'default';
      const agentId = context?.agentId;
      // Screen recording is primarily a visual proof surface. Audio capture is opt-in because
      // macOS terminates `screencapture -v -g` when microphone permission is unavailable, which
      // previously made an otherwise valid video recording disappear after this tool succeeded.
      const captureMicrophoneAudio = args.captureMicrophoneAudio === true;
      const captureSpeakerAudio = args.captureSpeakerAudio === true;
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

      const platform = process.platform;
      if (!['darwin', 'win32'].includes(platform)) {
        return this.formatErrorResult(`Screen recording is not supported on ${platform} yet.`, {
          display,
          sessionId,
        });
      }

      const recordingExtension = platform === 'win32' ? 'mp4' : DEFAULT_PATHS.RECORDING_EXTENSION;

      // Generate filename
      const filename = customFilename
        ? `${customFilename}.${recordingExtension}`
        : this.generateTimestampedFilename(DEFAULT_PATHS.RECORDING_PREFIX, recordingExtension);

      // Save to session folder when available, fallback to Desktop
      const sessionFolder = agentId
        ? this.desktopService.getSessionFolderPath(sessionId, agentId)
        : null;
      const baseFolder = sessionFolder ?? path.join(os.homedir(), 'Desktop');
      const outputPath = path.join(baseFolder, filename);
      const wantsAudio = captureMicrophoneAudio || captureSpeakerAudio;
      let recordingProcess: ReturnType<typeof spawn> | null = null;
      let audioEnabled = false;
      const audioFallbackReasons: string[] = [];

      if (platform === 'darwin') {
        // Start recording using spawn (non-blocking)
        const buildArgs = (audioFlag?: string): string[] => {
          const argsArray = ['-v', '-D', display.toString()];
          if (audioFlag) {
            argsArray.push(audioFlag);
          }
          argsArray.push(outputPath);
          return argsArray;
        };

        const audioFlag = wantsAudio ? (audioDeviceId ? `-G${audioDeviceId}` : '-g') : undefined;

        console.log(`🔍 [StartRecording] Command: screencapture ${buildArgs(audioFlag).join(' ')}`);

        const spawnRecording = (argsArray: string[]) =>
          spawn('screencapture', argsArray, {
            detached: false,
            // Keep stdin as a pipe so stop_recording can terminate the recording reliably by writing a
            // character. On some macOS versions, screencapture -v does not respond to SIGINT when
            // started without an interactive terminal.
            stdio: ['pipe', 'ignore', 'ignore'],
          });

        const ensureProcessAlive = async (
          processHandle: ReturnType<typeof spawn>,
          timeoutMs: number
        ): Promise<boolean> => {
          await new Promise(resolve => setTimeout(resolve, timeoutMs));
          return processHandle.exitCode === null;
        };

        recordingProcess = spawnRecording(buildArgs(audioFlag));
        audioEnabled = Boolean(audioFlag);

        if (audioFlag && !(await ensureProcessAlive(recordingProcess, 300))) {
          audioFallbackReasons.push('Audio capture failed to start; continuing without audio.');
          recordingProcess = spawnRecording(buildArgs(undefined));
          audioEnabled = false;
          if (!recordingProcess.pid || !(await ensureProcessAlive(recordingProcess, 300))) {
            throw new Error('Failed to start recording process');
          }
        }
      } else {
        // Windows: use ffmpeg + gdigrab
        const displays = await this.desktopService.getDisplays();
        const requestedIndex = Math.max(1, display);
        const targetDisplay = displays[requestedIndex - 1] ?? displays.find(d => d.primary) ?? null;
        if (!targetDisplay) {
          return this.formatErrorResult(ERROR_MESSAGES.INVALID_DISPLAY, {
            display,
            availableDisplays: displays.map(info => info.id),
          });
        }

        const bounds = targetDisplay.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 };
        const width = Math.max(1, Math.round(bounds.width));
        const height = Math.max(1, Math.round(bounds.height));
        const offsetX = Math.round(bounds.x ?? 0);
        const offsetY = Math.round(bounds.y ?? 0);

        let micDevice: string | null = null;
        let systemDevice: string | null = null;
        const audioInputs: string[] = [];
        let audioInputCount = 0;

        if (captureMicrophoneAudio || captureSpeakerAudio) {
          const audioDevices = await this.listWindowsAudioDevices();
          if (captureSpeakerAudio) {
            systemDevice = this.pickSystemAudioDevice(audioDevices);
          }
          if (captureMicrophoneAudio) {
            micDevice = this.pickMicrophoneDevice(audioDevices);
          }
        }

        if (captureSpeakerAudio) {
          if (systemDevice) {
            audioInputs.push(
              '-thread_queue_size',
              '512',
              '-f',
              'dshow',
              '-i',
              `audio=${systemDevice}`
            );
            audioInputCount += 1;
          } else {
            audioFallbackReasons.push(
              'System audio capture requested but no compatible loopback input device was available.'
            );
          }
        }

        if (captureMicrophoneAudio) {
          if (micDevice) {
            audioInputs.push(
              '-thread_queue_size',
              '512',
              '-f',
              'dshow',
              '-i',
              `audio=${micDevice}`
            );
            audioInputCount += 1;
          } else if (wantsAudio) {
            audioFallbackReasons.push(
              'Microphone capture requested but no microphone device was available.'
            );
          }
        }

        const filterComplex =
          audioInputCount > 1
            ? `[1:a][2:a]amix=inputs=2:duration=longest:dropout_transition=2[a]`
            : null;
        const audioMap = audioInputCount > 1 ? '[a]' : audioInputCount === 1 ? '1:a' : null;

        const ffmpegArgs = [
          '-y',
          '-f',
          'gdigrab',
          '-framerate',
          '30',
          '-offset_x',
          String(offsetX),
          '-offset_y',
          String(offsetY),
          '-video_size',
          `${width}x${height}`,
          '-i',
          'desktop',
          ...audioInputs,
          ...(filterComplex ? ['-filter_complex', filterComplex] : []),
          '-map',
          '0:v',
          ...(audioMap ? ['-map', audioMap] : []),
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          ...(audioMap ? ['-c:a', 'aac', '-b:a', '128k'] : []),
          // Fragmented MP4 so the file remains playable if the process is terminated.
          '-movflags',
          'frag_keyframe+empty_moov',
          outputPath,
        ];

        const ffmpegBinary = PathManager.getFfmpegBinaryPath();
        console.log(`🔍 [StartRecording] Command: ${ffmpegBinary} ${ffmpegArgs.join(' ')}`);

        const windowsRecordingProcess = spawn(ffmpegBinary, ffmpegArgs, {
          detached: false,
          stdio: ['pipe', 'ignore', 'pipe'],
          windowsHide: true,
        });
        recordingProcess = windowsRecordingProcess;

        const spawnError: Error | null = await new Promise(resolve => {
          let settled = false;
          windowsRecordingProcess.once('error', err => {
            if (settled) return;
            settled = true;
            resolve(err);
          });
          setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve(null);
          }, 400);
        });

        if (spawnError) {
          throw spawnError;
        }

        audioEnabled = audioInputCount > 0;

        if (wantsAudio && !audioEnabled) {
          audioFallbackReasons.push(
            'Audio capture requested but no audio devices were available; recording without audio.'
          );
        }
      }

      const audioFallbackReason =
        audioFallbackReasons.length > 0 ? audioFallbackReasons.join(' ') : undefined;

      if (!recordingProcess || !recordingProcess.pid) {
        throw new Error('Failed to start recording process');
      }
      const audioSummary = audioEnabled
        ? platform === 'win32'
          ? captureMicrophoneAudio && captureSpeakerAudio
            ? 'System + Mic'
            : captureSpeakerAudio
              ? 'System audio'
              : captureMicrophoneAudio
                ? 'Microphone'
                : 'On'
          : audioDeviceId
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

      const recordingState = {
        sessionId,
        agentId,
        pid: recordingProcess.pid,
        startTime: Date.now(),
        outputPath,
        display,
        audio: audioInfo,
        process: recordingProcess,
      };

      // Register recording in service
      this.desktopService.registerRecording(sessionId, recordingState);
      await this.desktopService.persistActiveRecording(recordingState);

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
      console.error(`âŒ [StartRecording] Error:`, error);
      return this.formatErrorResult(error.message || ERROR_MESSAGES.RECORDING_FAILED, {
        display: args.display,
        sessionId: args.sessionId,
      });
    }
  }

  private execFileAsync = promisify(execFile);

  private async listWindowsAudioDevices(): Promise<string[]> {
    try {
      await this.execFileAsync('ffmpeg', ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
        windowsHide: true,
      });
    } catch (error: any) {
      const stderr = (error?.stderr || error?.stdout || '').toString();
      const matches = Array.from(
        stderr.matchAll(/\"([^\"]+)\"\\s*\\(audio\\)/g)
      ) as RegExpMatchArray[];
      return matches.map(match => match[1]).filter((value): value is string => Boolean(value));
    }
    return [];
  }

  private pickMicrophoneDevice(devices: string[]): string | null {
    if (!devices || devices.length === 0) {
      return null;
    }
    const mic = devices.find(name => /microphone|mic/i.test(name));
    return mic ?? devices[0] ?? null;
  }

  private pickSystemAudioDevice(devices: string[]): string | null {
    if (!devices || devices.length === 0) {
      return null;
    }
    const systemPatterns = [
      /stereo mix/i,
      /what u hear/i,
      /wave out/i,
      /virtual-audio-capturer/i,
      /loopback/i,
    ];
    return devices.find(name => systemPatterns.some(pattern => pattern.test(name))) ?? null;
  }
}
