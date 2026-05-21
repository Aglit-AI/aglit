import { CallToolResult } from '@aglit-ai/types';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { BaseAppleTool } from '../../base-apple-tool';
import {
  CARTESIA_STT_MODEL,
  transcribeFileWithCartesia,
} from '../../../../../../voice/cartesia-speech-service';
import { PathManager } from '../../../../../../../utils/path-manager';

interface AudioCaptureResponse {
  type: 'success' | 'error';
  requestId: string;
  message?: string;
  error?: string;
  data?: {
    outputPath?: string;
    durationSeconds?: number;
    isRecording?: boolean;
  };
}

interface CallSession {
  phoneNumber: string;
  audioPath: string;
  startTime: Date;
  isActive: boolean;
}

type CallTranscription = {
  text: string;
  language?: string;
  duration?: number;
  segments: Array<{ start: number; end: number; text: string }>;
};

// Global state for the active call session
let activeSession: CallSession | null = null;
let audioCaptureProcess: ChildProcessWithoutNullStreams | null = null;
let rl: readline.Interface | null = null;
let audioCaptureLogStream: fs.WriteStream | null = null;
const pendingRequests = new Map<
  string,
  {
    resolve: (value: AudioCaptureResponse) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

const ensureAudioCaptureLogStream = (): fs.WriteStream | null => {
  if (audioCaptureLogStream) {
    return audioCaptureLogStream;
  }
  try {
    const logDir = PathManager.getHelperLogDirectory();
    fs.mkdirSync(logDir, { recursive: true });
    audioCaptureLogStream = fs.createWriteStream(path.join(logDir, 'audio-capture-helper.log'), {
      flags: 'a',
    });
    return audioCaptureLogStream;
  } catch {
    return null;
  }
};

const closeAudioCaptureLogStream = (): void => {
  if (audioCaptureLogStream) {
    audioCaptureLogStream.end();
    audioCaptureLogStream = null;
  }
};

/**
 * Unified Call Tool with operations: start, view, end
 */
export class CallTool extends BaseAppleTool {
  get id(): string {
    return 'office_app_call';
  }

  get name(): string {
    return 'office_app_call';
  }

  get displayName(): string {
    return 'Call';
  }

  get description(): string {
    return 'Manage phone calls with live transcription. Operations: start (initiate call and begin recording), view (view current transcription), end (stop recording and get final transcription). Use phone numbers (e.g., +1XXXXXXXXXX).';
  }

  get shortDescription(): string {
    return 'Call and transcribe';
  }

  get categories(): string[] {
    return ['Apple', 'Phone'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'com.apple.FaceTime';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.FaceTime';
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const action = (args.action ?? args.operation) as string | undefined;
      const { phoneNumber } = args;

      switch (action) {
        case 'start':
          return await this.startCall(phoneNumber);
        case 'end':
          return await this.stopCall();
        case 'view':
          return await this.viewTranscription();
        default:
          return this.formatErrorResult(
            `Unknown action: ${action ?? 'unknown'}. Use 'start', 'view', or 'end'.`
          );
      }
    } catch (error: any) {
      console.error('❌ [CallTranscription] Execution failed:', error);
      return this.formatErrorResult(error.message || 'An unexpected error occurred');
    }
  }

  private async startCall(phoneNumber: string): Promise<CallToolResult> {
    if (!phoneNumber) {
      return this.formatErrorResult('phoneNumber is required for start operation');
    }

    if (activeSession?.isActive) {
      return this.formatErrorResult(
        `A call is already active to ${activeSession.phoneNumber}. Use end first.`
      );
    }

    console.log(`📞 [Call] Starting call to ${phoneNumber}`);

    // Create audio path for this session
    const audioPath = path.join(os.tmpdir(), `call-recording-${Date.now()}.wav`);

    // Store session immediately (fire and forget)
    activeSession = {
      phoneNumber,
      audioPath,
      startTime: new Date(),
      isActive: true,
    };

    // Fire and forget: initiate call and start audio capture in background
    this.initiateCallAndCapture(phoneNumber, audioPath).catch(error => {
      console.error('❌ [Call] Background call/capture failed:', error);
    });

    return this.formatSuccessResult(
      `📞 **Call Starting**\n\n` +
        `**To:** ${phoneNumber}\n` +
        `**Status:** Initiating...\n` +
        `**Started:** ${activeSession.startTime.toLocaleTimeString()}\n\n` +
        `Use \`view\` to see live transcription, or \`end\` to stop.`,
      {
        phoneNumber,
        status: 'starting',
        startTime: activeSession.startTime.toISOString(),
      }
    );
  }

  private async initiateCallAndCapture(phoneNumber: string, audioPath: string): Promise<void> {
    // Step 1: Initiate the call
    const callResult = await this.initiateCall(phoneNumber);
    if (!callResult.success) {
      console.error('❌ [Call] Failed to initiate call:', callResult.error);
      return;
    }

    // Step 2: Wait for call to connect
    console.log('⏳ [Call] Waiting for call to connect...');
    await this.sleep(3000);

    // Step 3: Start audio capture
    console.log('🎙️ [Call] Starting audio capture...');
    try {
      await this.startAudioCapture(audioPath);
      console.log('✅ [Call] Audio capture started');
    } catch (error) {
      console.error('❌ [Call] Failed to start audio capture:', error);
    }
  }

  private async stopCall(): Promise<CallToolResult> {
    if (!activeSession?.isActive) {
      return this.formatErrorResult('No active call to stop.');
    }

    console.log('🛑 [CallTranscription] Stopping call...');

    // Stop audio capture
    const stopResult = await this.stopAudioCapture();
    await this.cleanup();

    const duration = (Date.now() - activeSession.startTime.getTime()) / 1000;
    const audioPath = activeSession.audioPath;
    const phoneNumber = activeSession.phoneNumber;

    // Clear session
    activeSession = null;

    // Transcribe the full recording
    let transcription = null;
    if (fs.existsSync(audioPath)) {
      const fileStats = fs.statSync(audioPath);
      if (fileStats.size > 1000) {
        console.log('📝 [CallTranscription] Transcribing audio...');
        transcription = await this.transcribeCallAudio(audioPath);
      }
      // Cleanup audio file
      try {
        fs.unlinkSync(audioPath);
      } catch (e) {
        // Ignore
      }
    }

    return this.formatSuccessResult(
      `📞 **Call Ended**\n\n` +
        `**To:** ${phoneNumber}\n` +
        `**Duration:** ${duration.toFixed(1)}s\n` +
        `**Language:** ${transcription?.language || 'en'}\n\n` +
        `---\n\n` +
        `**Transcription:**\n\n${transcription?.text || '(No speech detected)'}`,
      {
        phoneNumber,
        durationSeconds: duration,
        transcription: transcription?.text,
        segments: transcription?.segments,
        language: transcription?.language,
      }
    );
  }

  private async viewTranscription(): Promise<CallToolResult> {
    if (!activeSession?.isActive) {
      return this.formatErrorResult('No active call. Use start_call first.');
    }

    const duration = (Date.now() - activeSession.startTime.getTime()) / 1000;
    const audioPath = activeSession.audioPath;

    // Check if we have audio to transcribe
    if (!fs.existsSync(audioPath)) {
      return this.formatSuccessResult(
        `📞 **Call Active**\n\n` +
          `**To:** ${activeSession.phoneNumber}\n` +
          `**Duration:** ${duration.toFixed(1)}s\n\n` +
          `(No audio captured yet)`,
        {
          phoneNumber: activeSession.phoneNumber,
          durationSeconds: duration,
          transcription: '',
        }
      );
    }

    const fileStats = fs.statSync(audioPath);
    if (fileStats.size < 1000) {
      return this.formatSuccessResult(
        `📞 **Call Active**\n\n` +
          `**To:** ${activeSession.phoneNumber}\n` +
          `**Duration:** ${duration.toFixed(1)}s\n\n` +
          `(Recording in progress, not enough audio yet)`,
        {
          phoneNumber: activeSession.phoneNumber,
          durationSeconds: duration,
          transcription: '',
        }
      );
    }

    // Transcribe current audio
    console.log('📝 [CallTranscription] Transcribing current audio...');
    let transcription: CallTranscription | null = null;

    try {
      transcription = await this.transcribeCallAudio(audioPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.formatSuccessResult(
        `📞 **Call Active**\n\n` +
          `**To:** ${activeSession.phoneNumber}\n` +
          `**Duration:** ${duration.toFixed(1)}s\n\n` +
          `(Transcription error: ${message})`,
        {
          phoneNumber: activeSession.phoneNumber,
          durationSeconds: duration,
          error: message,
        }
      );
    }

    return this.formatSuccessResult(
      `📞 **Call Active** (Live Transcription)\n\n` +
        `**To:** ${activeSession.phoneNumber}\n` +
        `**Duration:** ${duration.toFixed(1)}s\n` +
        `**Language:** ${transcription?.language || 'en'}\n\n` +
        `---\n\n` +
        `**Transcription:**\n\n${transcription?.text || '(No speech detected yet)'}`,
      {
        phoneNumber: activeSession.phoneNumber,
        durationSeconds: duration,
        transcription: transcription?.text,
        segments: transcription?.segments,
        language: transcription?.language,
        isLive: true,
      }
    );
  }

  private async transcribeCallAudio(audioPath: string): Promise<CallTranscription> {
    const result = await transcribeFileWithCartesia(audioPath, {
      modelId: CARTESIA_STT_MODEL,
      language: 'en',
    });
    const words = Array.isArray(result.words) ? result.words : [];
    const start = typeof words[0]?.start === 'number' ? words[0]!.start! : 0;
    const end =
      typeof words[words.length - 1]?.end === 'number'
        ? words[words.length - 1]!.end!
        : result.durationSeconds || start;
    const text = result.text?.trim() || '';
    return {
      text,
      language: result.language || 'en',
      duration: result.durationSeconds,
      segments: text ? [{ start, end, text }] : [],
    };
  }

  private async initiateCall(phoneNumber: string): Promise<{ success: boolean; error?: string }> {
    // Format phone number for URL
    const cleanNumber = phoneNumber.replace(/[^+\d]/g, '');
    const urlScheme = `facetime-audio://${cleanNumber}`;

    // Step 1: Trigger the call via URL scheme
    const triggerScript = `
tell application "System Events"
    open location "${urlScheme}"
end tell
`;

    const triggerResult = await this.executeAppleScript({
      script: triggerScript,
      timeout: 5000,
    });

    if (!triggerResult.success) {
      return {
        success: false,
        error: triggerResult.error,
      };
    }

    // Step 2: Wait for notification to appear, then click the Call button
    await this.sleep(2000);

    const clickCallScript = `
tell application "System Events"
    tell process "NotificationCenter"
        set allElements to entire contents
        repeat with elem in allElements
            try
                set elemClass to class of elem as string
                set elemDesc to description of elem
                if elemClass contains "button" and elemDesc is "Call" then
                    click elem
                    return "success"
                end if
            end try
        end repeat
        return "Call button not found in NotificationCenter"
    end tell
end tell
`;

    const clickResult = await this.executeAppleScript({
      script: clickCallScript,
      timeout: 10000,
    });

    if (clickResult.output === 'success') {
      return { success: true };
    }

    console.warn('⚠️ [CallTranscription] Could not auto-click Call button:', clickResult.output);
    return {
      success: true,
      error: 'Call initiated but may require manual confirmation',
    };
  }

  private async startAudioCapture(outputPath: string): Promise<AudioCaptureResponse> {
    await this.ensureHelperProcess();

    const requestId = randomUUID();

    // Capture system audio (not app-specific) to avoid permission issues
    return this.sendCommand({
      type: 'start',
      requestId,
      outputPath,
      // Don't specify appBundleId - capture all system audio
    });
  }

  private async stopAudioCapture(): Promise<AudioCaptureResponse> {
    if (!audioCaptureProcess) {
      return { type: 'success', requestId: 'none', message: 'No capture running' };
    }

    const requestId = randomUUID();

    try {
      return await this.sendCommand({
        type: 'stop',
        requestId,
      });
    } catch (error) {
      return { type: 'error', requestId, error: String(error) };
    }
  }

  private async sendCommand(command: any): Promise<AudioCaptureResponse> {
    return new Promise((resolve, reject) => {
      if (!audioCaptureProcess || !audioCaptureProcess.stdin) {
        reject(new Error('Audio capture helper not running'));
        return;
      }

      const timer = setTimeout(() => {
        pendingRequests.delete(command.requestId);
        reject(new Error('Audio capture command timed out'));
      }, 30000);

      pendingRequests.set(command.requestId, { resolve, reject, timer });

      try {
        audioCaptureProcess.stdin.write(JSON.stringify(command) + '\n');
      } catch (error) {
        pendingRequests.delete(command.requestId);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  private async ensureHelperProcess(): Promise<void> {
    if (audioCaptureProcess && !audioCaptureProcess.killed) {
      return;
    }

    const helperPath = this.resolveHelperPath();

    return new Promise((resolve, reject) => {
      try {
        ensureAudioCaptureLogStream();
        const child = spawn(helperPath, [], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        audioCaptureProcess = child;

        const rlInterface = readline.createInterface({ input: child.stdout });
        rl = rlInterface;

        rlInterface.on('line', line => {
          this.handleHelperLine(line);
        });

        child.stderr?.on('data', chunk => {
          audioCaptureLogStream?.write(chunk);
          const text = chunk?.toString?.();
          if (text && text.trim().length > 0) {
            console.log('[AudioCapture] stderr:', text.trim());
          }
        });

        child.once('error', error => {
          reject(error);
        });

        child.once('spawn', () => {
          resolve();
        });

        child.once('exit', () => {
          audioCaptureProcess = null;
          rl?.close();
          rl = null;
          closeAudioCaptureLogStream();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  private handleHelperLine(line: string): void {
    try {
      const response = JSON.parse(line) as AudioCaptureResponse;

      if (!response.requestId) {
        console.warn('[AudioCapture] Response without requestId:', line);
        return;
      }

      const pending = pendingRequests.get(response.requestId);
      if (pending) {
        pendingRequests.delete(response.requestId);
        clearTimeout(pending.timer);
        pending.resolve(response);
      }
    } catch (error) {
      console.warn('[AudioCapture] Failed to parse response:', line);
    }
  }

  private resolveHelperPath(): string {
    const candidates = [
      // Development path
      path.resolve(
        __dirname,
        '../../../../../../../../../native/audio-capture-helper/.build/debug/AudioCaptureHelper'
      ),
      // From workspace root
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/audio-capture-helper/.build/debug/AudioCaptureHelper'
      ),
      // Release path
      path.resolve(
        __dirname,
        '../../../../../../../../../native/audio-capture-helper/.build/release/AudioCaptureHelper'
      ),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    throw new Error(
      `Audio capture helper not found. Build it with: cd packages/desktop-app/native/audio-capture-helper && swift build`
    );
  }

  private async cleanup(): Promise<void> {
    for (const [, pending] of pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Cleanup'));
    }
    pendingRequests.clear();

    if (rl) {
      rl.close();
      rl = null;
    }

    if (audioCaptureProcess) {
      try {
        audioCaptureProcess.kill('SIGTERM');
      } catch {
        // Ignore
      }
      audioCaptureProcess = null;
    }
    closeAudioCaptureLogStream();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
