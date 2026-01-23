import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { container } from 'tsyringe';

import { CallToolResult, WELL_KNOWN_APP_IDS, FileFrame, LiveStream } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  transcribeAudioWithDiarization,
  transcribeAudioStreaming,
  WhisperTranscriptionSegment,
} from '../../../../stt-bridge';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';

// Known meeting app bundle IDs for convenience
const MEETING_APPS: Record<string, string> = {
  zoom: 'us.zoom.xos',
  teams: 'com.microsoft.teams',
  teams2: 'com.microsoft.teams2',
  slack: 'com.tinyspeck.slackmacgap',
  discord: 'com.hhmu.discord',
  webex: 'com.webex.meetingmanager',
  facetime: 'com.apple.FaceTime',
  chrome: 'com.google.Chrome',
  safari: 'com.apple.Safari',
  firefox: 'org.mozilla.firefox',
  edge: 'com.microsoft.edgemac',
  arc: 'company.thebrowser.Browser',
};

interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: Array<{
    start: number;
    end: number;
    word: string;
    probability?: number;
  }>;
}

interface TranscriptionResult {
  text: string;
  language: string;
  language_probability?: number;
  duration?: number;
  segments: TranscriptionSegment[];
  speakers?: string[];
  speaker_count?: number;
  diarization_backend?: string;
  error?: string;
}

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

interface RecordingSession {
  id: string;
  source: string;
  appBundleId?: string;
  audioPath: string;
  startTime: Date;
  isActive: boolean;
  numSpeakers?: number;
  streamId?: string;
  agentId?: string;
  sessionId?: string;
}

// Interface for tracking transcript lines in the live stream
interface TranscriptLine {
  speaker: string;
  text: string;
  timestamp: number;
}

// Global state for live recording
let activeRecording: RecordingSession | null = null;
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

function getWhisperVenvDir(diarize: boolean): string {
  const envName = diarize ? 'whisper-diarize-local' : 'whisper';
  return path.join(PathManager.getPythonVenvsPath(), envName);
}

function getWhisperPython(diarize: boolean): string {
  return path.join(getWhisperVenvDir(diarize), 'bin', 'python3');
}

function resolveWhisperScript(): string {
  const dir = __dirname;
  const candidates = [
    path.resolve(dir, '../../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../../../../scripts/whisper_transcribe.py'),
    path.resolve(process.cwd(), 'packages/desktop-app/api/scripts/whisper_transcribe.py'),
    path.resolve(process.cwd(), 'scripts/whisper_transcribe.py'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveAudioCaptureHelper(): string {
  const candidates = [
    // Development paths
    path.resolve(
      __dirname,
      '../../../../../../../../native/audio-capture-helper/.build/debug/AudioCaptureHelper'
    ),
    path.resolve(
      __dirname,
      '../../../../../../../../native/audio-capture-helper/.build/release/AudioCaptureHelper'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/audio-capture-helper/.build/debug/AudioCaptureHelper'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/audio-capture-helper/.build/release/AudioCaptureHelper'
    ),
    // Production paths
    path.join(PathManager.getAppInstallationPath(), 'native/AudioCaptureHelper'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Audio capture helper not found. Build it with:\n` +
      `  cd packages/desktop-app/native/audio-capture-helper && swift build`
  );
}

/**
 * Speech-to-text transcription tool using Whisper
 *
 * Supports two modes:
 * 1. File transcription: Pass audio_path to transcribe an existing file
 * 2. Live recording: Use action='start' to capture system/app audio, then action='stop' to transcribe
 */
export class TranscribeSpeechTool extends BaseTool {
  get id(): string {
    return 'office_transcribe';
  }

  get name(): string {
    return 'office_transcribe';
  }

  get displayName(): string {
    return 'Transcribe';
  }

  get description(): string {
    return `Transcribe audio to text using Whisper with speaker diarization.

**File Mode:** Pass audio_path to transcribe an existing file.

**Live Recording Mode:** Capture system audio (for meetings, calls, etc.):
- action='start': Begin recording (optionally specify app like 'zoom', 'teams', 'chrome')
- action='stop': Stop recording and get transcription with speaker labels

Speaker diarization identifies different speakers as SPEAKER_00, SPEAKER_01, etc.`;
  }

  get shortDescription(): string {
    return 'Transcribe audio with speaker diarization';
  }

  get categories(): string[] {
    return ['System', 'Audio'];
  }

  get providerId(): string {
    return 'system';
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const actionRaw = args.action as string | undefined;
      const action = actionRaw === 'file' ? undefined : actionRaw;

      // If action is specified, handle live recording
      if (action) {
        switch (action) {
          case 'start':
            return await this.startRecording(args, context);
          case 'stop':
            return await this.stopRecording(args, context);
          case 'status':
            return this.getRecordingStatus();
          default:
            return this.createErrorResult(
              `Unknown action: ${action}. Use 'start', 'stop', or 'status'.`,
              { windowId: 'system' }
            );
        }
      }

      // Default: file transcription mode
      return await this.transcribeFile(args, context);
    } catch (error: any) {
      console.error('[TranscribeSpeechTool] Error:', error);
      return this.createErrorResult(error.message || 'Transcription failed', {
        windowId: 'system',
      });
    }
  }

  // ========== Live Stream Helpers ==========

  private getLiveStreamController(): LiveStreamControllerService | null {
    try {
      return container.resolve(LiveStreamControllerService);
    } catch {
      return null;
    }
  }

  private async publishTranscriptStream(
    agentId: string,
    sessionId: string,
    streamId: string,
    transcriptLines: TranscriptLine[],
    status: 'running' | 'ended' = 'running',
    summary?: string
  ): Promise<void> {
    const controller = this.getLiveStreamController();
    if (!controller) {
      return;
    }

    const now = Date.now();

    // Build the transcript content as plain text
    const content = this.buildTranscriptContent(transcriptLines);

    // Create a file frame with the transcript content
    const frame: FileFrame = {
      type: 'file',
      operation: transcriptLines.length > 0 ? 'update' : 'create',
      summary: summary || 'Live transcription',
      after: content,
      timestamp: now,
    };

    const event: LiveStream = {
      streamId,
      sessionId,
      agentId,
      appId: WELL_KNOWN_APP_IDS.FILE,
      appName: 'Transcription',
      windowId: streamId,
      windowName: 'Live Transcript',
      timestamp: now,
      createdAt: now,
      status,
      frames: [frame],
    };

    await controller.publishEvent(agentId, sessionId, event);
  }

  private buildTranscriptContent(lines: TranscriptLine[]): string {
    if (lines.length === 0) {
      return '(Listening...)\n';
    }

    // Group consecutive lines by speaker and format
    const result: string[] = [];
    let currentSpeaker = '';
    let currentText = '';

    for (const line of lines) {
      if (line.speaker !== currentSpeaker) {
        if (currentText) {
          result.push(`${currentSpeaker}: ${currentText.trim()}`);
        }
        currentSpeaker = line.speaker;
        currentText = line.text;
      } else {
        currentText += ' ' + line.text;
      }
    }

    // Add the last group
    if (currentText) {
      result.push(`${currentSpeaker}: ${currentText.trim()}`);
    }

    return result.join('\n') + '\n';
  }

  // ========== Live Recording Mode ==========

  private async startRecording(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    if (activeRecording?.isActive) {
      return this.createErrorResult(
        `Already recording from ${activeRecording.source}. Use action='stop' first.`,
        { windowId: 'system' }
      );
    }

    const { app, num_speakers, live_stream } = args;

    // Resolve app bundle ID if specified
    let appBundleId: string | undefined;
    let sourceName = 'System Audio';
    if (app) {
      const normalizedName = app.toLowerCase().replace(/\s+/g, '');
      appBundleId = MEETING_APPS[normalizedName];
      if (!appBundleId) {
        // Check if it's already a bundle ID
        if (app.includes('.')) {
          appBundleId = app;
        } else {
          return this.createErrorResult(
            `Unknown app: ${app}. Supported: ${Object.keys(MEETING_APPS).join(', ')}, or use a bundle ID.`,
            { windowId: 'system' }
          );
        }
      }
      sourceName = app;
    }

    console.log(
      `🎙️ [Transcribe] Starting recording from ${sourceName}${appBundleId ? ` (${appBundleId})` : ''}`
    );

    // Create audio path
    const recordingSessionId = randomUUID().slice(0, 8);
    const audioDir = path.join(PathManager.getUserDataPath(), 'recordings');
    fs.mkdirSync(audioDir, { recursive: true });
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;
    const filenamePrefix = sessionId
      ? `recording-${sessionId}-${recordingSessionId}`
      : `recording-${recordingSessionId}`;
    const audioPath = path.join(audioDir, `${filenamePrefix}-${Date.now()}.wav`);

    // Create stream ID for live transcription if requested
    const streamId = live_stream ? `transcript-${recordingSessionId}` : undefined;

    // Store session
    activeRecording = {
      id: recordingSessionId,
      source: sourceName,
      appBundleId,
      audioPath,
      startTime: new Date(),
      isActive: true,
      numSpeakers: num_speakers,
      streamId,
      agentId,
      sessionId,
    };

    // Start audio capture
    try {
      await this.startAudioCapture(audioPath, appBundleId);
      console.log('✅ [Transcribe] Audio capture started');

      // Initialize live stream if requested
      if (streamId && agentId && sessionId) {
        await this.publishTranscriptStream(
          agentId,
          sessionId,
          streamId,
          [],
          'running',
          `Recording from ${sourceName}...`
        );
        console.log(`📡 [Transcribe] Live stream started: ${streamId}`);
      }

      return this.createSuccessResult(
        {
          success: true,
          action: 'started',
          sessionId: recordingSessionId,
          source: sourceName,
          startTime: activeRecording.startTime.toISOString(),
          streamId,
        },
        'system',
        `🎙️ **Recording Started**\n\n` +
          `**Session:** ${recordingSessionId}\n` +
          `**Source:** ${sourceName}\n` +
          `**Started:** ${activeRecording.startTime.toLocaleTimeString()}\n` +
          `${num_speakers ? `**Expected Speakers:** ${num_speakers}\n` : ''}` +
          `${streamId ? `**Live Stream:** ${streamId}\n` : ''}` +
          `\nUse \`action='stop'\` to end recording and get transcription with speaker labels.`
      );
    } catch (error: any) {
      activeRecording = null;
      return this.createErrorResult(`Failed to start recording: ${error.message}`, {
        windowId: 'system',
      });
    }
  }

  private async stopRecording(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!activeRecording?.isActive) {
      return this.createErrorResult("No active recording. Use action='start' first.", {
        windowId: 'system',
      });
    }

    console.log('🛑 [Transcribe] Stopping recording...');

    const session = activeRecording;
    const duration = (Date.now() - session.startTime.getTime()) / 1000;

    // Stop audio capture
    try {
      await this.stopAudioCapture();
    } catch (error) {
      console.warn('⚠️ [Transcribe] Error stopping capture:', error);
    }

    await this.cleanupCapture();

    // Clear session
    activeRecording = null;

    // Update live stream to show processing state
    if (session.streamId && session.agentId && session.sessionId) {
      await this.publishTranscriptStream(
        session.agentId,
        session.sessionId,
        session.streamId,
        [{ speaker: 'System', text: 'Processing audio...', timestamp: Date.now() }],
        'running',
        'Processing audio...'
      );
    }

    // Transcribe with diarization (always enabled for live recordings)
    let transcription: any = null;
    if (fs.existsSync(session.audioPath)) {
      const fileStats = fs.statSync(session.audioPath);
      if (fileStats.size > 1000) {
        console.log('📝 [Transcribe] Transcribing with speaker diarization...');
        const model = args.model || 'base';
        const result = await transcribeAudioWithDiarization(session.audioPath, {
          model,
          numSpeakers: session.numSpeakers,
          language: args.language,
        });
        if (result.data) {
          transcription = result.data;
        } else if (result.error) {
          console.error('❌ [Transcribe] Diarization error:', result.error);
        }
      }
    }

    // Convert segments to transcript lines and update live stream
    if (session.streamId && session.agentId && session.sessionId) {
      const transcriptLines: TranscriptLine[] = [];
      if (transcription?.segments) {
        for (const segment of transcription.segments) {
          transcriptLines.push({
            speaker: segment.speaker || 'Speaker',
            text: segment.text?.trim() || '',
            timestamp: segment.start * 1000,
          });
        }
      }

      // Publish final transcript and mark stream as ended
      await this.publishTranscriptStream(
        session.agentId,
        session.sessionId,
        session.streamId,
        transcriptLines,
        'ended',
        `Transcription complete (${this.formatDuration(duration)})`
      );
      console.log(`📡 [Transcribe] Live stream ended: ${session.streamId}`);
    }

    // Format transcription with speaker labels
    const formattedTranscript = this.formatTranscriptWithSpeakers(transcription);

    return this.createSuccessResult(
      {
        success: true,
        action: 'stopped',
        sessionId: session.id,
        source: session.source,
        duration: duration,
        speaker_count: transcription?.speaker_count || 0,
        speakers: transcription?.speakers || [],
        text: transcription?.text || '',
        segments: transcription?.segments || [],
        language: transcription?.language,
        audio_path: session.audioPath,
        streamId: session.streamId,
      },
      'system',
      `🎙️ **Recording Ended**\n\n` +
        `**Session:** ${session.id}\n` +
        `**Source:** ${session.source}\n` +
        `**Duration:** ${this.formatDuration(duration)}\n` +
        `**Speakers Detected:** ${transcription?.speaker_count || 0}\n\n` +
        `---\n\n` +
        `**Transcription:**\n\n${formattedTranscript || '(No speech detected)'}\n\n` +
        `---\n\n` +
        `📁 Audio saved: \`${session.audioPath}\``
    );
  }

  private getRecordingStatus(): CallToolResult {
    if (!activeRecording?.isActive) {
      return this.createSuccessResult({ isRecording: false }, 'system', 'No active recording.');
    }

    const duration = (Date.now() - activeRecording.startTime.getTime()) / 1000;

    return this.createSuccessResult(
      {
        isRecording: true,
        sessionId: activeRecording.id,
        source: activeRecording.source,
        duration: duration,
        startTime: activeRecording.startTime.toISOString(),
      },
      'system',
      `🎙️ **Recording Active**\n\n` +
        `**Session:** ${activeRecording.id}\n` +
        `**Source:** ${activeRecording.source}\n` +
        `**Duration:** ${this.formatDuration(duration)}`
    );
  }

  private formatTranscriptWithSpeakers(transcription: any): string {
    if (!transcription?.segments || transcription.segments.length === 0) {
      return transcription?.text || '';
    }

    // Group consecutive segments by speaker
    const lines: string[] = [];
    let currentSpeaker = '';

    for (const segment of transcription.segments) {
      const speaker = segment.speaker || 'UNKNOWN';
      const text = segment.text?.trim();

      if (!text) continue;

      if (speaker !== currentSpeaker) {
        currentSpeaker = speaker;
        lines.push(`\n**[${speaker}]:** ${text}`);
      } else {
        lines.push(text);
      }
    }

    return lines.join(' ').trim();
  }

  private formatDuration(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    if (mins > 0) {
      return `${mins}m ${secs}s`;
    }
    return `${secs}s`;
  }

  // ========== Audio Capture Helper ==========

  private async startAudioCapture(outputPath: string, appBundleId?: string): Promise<void> {
    await this.ensureHelperProcess();

    const requestId = randomUUID();

    const response = await this.sendCaptureCommand({
      type: 'start',
      requestId,
      outputPath,
      appBundleId,
    });

    if (response.type === 'error') {
      throw new Error(response.error || 'Failed to start audio capture');
    }
  }

  private async stopAudioCapture(): Promise<AudioCaptureResponse> {
    if (!audioCaptureProcess) {
      return { type: 'success', requestId: 'none', message: 'No capture running' };
    }

    const requestId = randomUUID();

    try {
      return await this.sendCaptureCommand({
        type: 'stop',
        requestId,
      });
    } catch (error) {
      return { type: 'error', requestId, error: String(error) };
    }
  }

  private async sendCaptureCommand(command: any): Promise<AudioCaptureResponse> {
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

    const helperPath = resolveAudioCaptureHelper();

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
            console.log('[Transcribe:AudioCapture] stderr:', text.trim());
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
        console.warn('[Transcribe:AudioCapture] Response without requestId:', line);
        return;
      }

      const pending = pendingRequests.get(response.requestId);
      if (pending) {
        pendingRequests.delete(response.requestId);
        clearTimeout(pending.timer);
        pending.resolve(response);
      }
    } catch (error) {
      console.warn('[Transcribe:AudioCapture] Failed to parse response:', line);
    }
  }

  private async cleanupCapture(): Promise<void> {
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

  // ========== File Transcription Mode ==========

  private async transcribeFile(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const {
      audio_path,
      model = 'base',
      language,
      diarize = false,
      num_speakers,
      word_timestamps = false,
      live_stream = false,
    } = args;

    // Context for live streaming
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;

    // Validate audio path
    if (!audio_path || typeof audio_path !== 'string') {
      return this.createErrorResult('audio_path parameter is required', { windowId: 'system' });
    }

    // Resolve path (handle ~ expansion)
    const resolvedPath = audio_path.startsWith('~/')
      ? path.join(os.homedir(), audio_path.slice(2))
      : audio_path;

    if (!fs.existsSync(resolvedPath)) {
      return this.createErrorResult(`Audio file not found: ${resolvedPath}`, {
        windowId: 'system',
      });
    }

    // Check if Python environment is available
    const pythonPath = getWhisperPython(diarize);
    if (!fs.existsSync(pythonPath)) {
      const envName = diarize ? 'whisper-diarize-local' : 'whisper';
      return this.createErrorResult(
        `Whisper Python environment not found. Run: node scripts/setup-python-deps.js --env ${envName}`,
        { windowId: 'system' }
      );
    }

    const scriptPath = resolveWhisperScript();
    if (!fs.existsSync(scriptPath)) {
      return this.createErrorResult(`Whisper script not found at ${scriptPath}`, {
        windowId: 'system',
      });
    }

    // Build command arguments
    const cmdArgs = [scriptPath, resolvedPath, '--model', model];

    if (language) {
      cmdArgs.push('--language', language);
    }

    if (diarize) {
      cmdArgs.push('--diarize-local');
      if (num_speakers) {
        cmdArgs.push('--num-speakers', String(num_speakers));
      }
    }

    if (word_timestamps) {
      cmdArgs.push('--word-timestamps');
    }

    // Create stream ID for live transcription if requested
    const streamId = live_stream ? `transcript-file-${randomUUID().slice(0, 8)}` : undefined;

    // Initialize live stream if requested
    if (streamId && agentId && sessionId) {
      await this.publishTranscriptStream(
        agentId,
        sessionId,
        streamId,
        [],
        'running',
        `Transcribing ${path.basename(resolvedPath)}...`
      );
      console.log(`📡 [Transcribe] Live stream started for file: ${streamId}`);
    }

    // For non-diarized streaming transcription, use the streaming API
    if (live_stream && !diarize && agentId && sessionId && streamId) {
      const transcriptLines: TranscriptLine[] = [];
      let detectedLanguage: string | undefined;
      let audioDuration: number | undefined;

      // Use streaming transcription with segment callbacks
      const streamResult = await transcribeAudioStreaming(
        resolvedPath,
        { model, language },
        {
          onInfo: info => {
            detectedLanguage = info.language;
            audioDuration = info.duration;
          },
          onSegment: (segment: WhisperTranscriptionSegment) => {
            transcriptLines.push({
              speaker: 'Speaker',
              text: segment.text?.trim() || '',
              timestamp: segment.start * 1000,
            });

            // Update the live stream with new segment
            this.publishTranscriptStream(
              agentId,
              sessionId,
              streamId,
              transcriptLines,
              'running',
              `Transcribing... (${transcriptLines.length} segments)`
            ).catch(console.warn);
          },
          onDone: () => {
            // Final update will be done below
          },
        }
      );

      if (streamResult.error) {
        // Mark stream as ended with error
        if (streamId) {
          await this.publishTranscriptStream(
            agentId,
            sessionId,
            streamId,
            [{ speaker: 'Error', text: streamResult.error, timestamp: Date.now() }],
            'ended',
            'Transcription failed'
          );
        }
        return this.createErrorResult(streamResult.error, { windowId: 'system' });
      }

      // Mark stream as ended
      await this.publishTranscriptStream(
        agentId,
        sessionId,
        streamId,
        transcriptLines,
        'ended',
        `Transcription complete (${transcriptLines.length} segments)`
      );
      console.log(`📡 [Transcribe] Live stream ended: ${streamId}`);

      // Build full text from segments
      const fullText = transcriptLines.map(l => l.text).join(' ');
      const duration = audioDuration ? `${audioDuration.toFixed(1)}s` : 'unknown';

      const message = [
        `**Transcription Complete**`,
        '',
        `- Language: ${detectedLanguage || 'auto-detected'}`,
        `- Duration: ${duration}`,
        `- Segments: ${transcriptLines.length}`,
        '',
        '**Text:**',
        '',
        fullText || '(No speech detected)',
      ].join('\n');

      return this.createSuccessResult(
        {
          success: true,
          text: fullText,
          language: detectedLanguage,
          duration: audioDuration,
          segments: transcriptLines.map((l, i) => ({
            start: l.timestamp / 1000,
            end: transcriptLines[i + 1]?.timestamp / 1000 || (l.timestamp + 5000) / 1000,
            text: l.text,
          })),
          streamId,
        },
        'system',
        message
      );
    }

    // Run transcription (non-streaming mode, or diarization mode)
    const result = await this.runTranscription(pythonPath, cmdArgs);

    if (result.error) {
      // Mark stream as ended with error
      if (streamId && agentId && sessionId) {
        await this.publishTranscriptStream(
          agentId,
          sessionId,
          streamId,
          [{ speaker: 'Error', text: result.error, timestamp: Date.now() }],
          'ended',
          'Transcription failed'
        );
      }
      return this.createErrorResult(result.error, { windowId: 'system' });
    }

    // Update live stream with final diarized transcript
    if (streamId && agentId && sessionId && result.segments) {
      const transcriptLines: TranscriptLine[] = result.segments.map(segment => ({
        speaker: segment.speaker || 'Speaker',
        text: segment.text?.trim() || '',
        timestamp: segment.start * 1000,
      }));

      await this.publishTranscriptStream(
        agentId,
        sessionId,
        streamId,
        transcriptLines,
        'ended',
        `Transcription complete (${result.speaker_count || 1} speakers)`
      );
      console.log(`📡 [Transcribe] Live stream ended: ${streamId}`);
    }

    // Build success message
    const duration = result.duration ? `${result.duration.toFixed(1)}s` : 'unknown';
    const speakerInfo = result.speaker_count ? ` (${result.speaker_count} speakers detected)` : '';

    const message = [
      `**Transcription Complete**${speakerInfo}`,
      '',
      `- Language: ${result.language || 'auto-detected'}`,
      `- Duration: ${duration}`,
      `- Segments: ${result.segments?.length || 0}`,
      '',
      '**Text:**',
      '',
      result.text || '(No speech detected)',
    ].join('\n');

    return this.createSuccessResult(
      {
        success: true,
        text: result.text,
        language: result.language,
        language_probability: result.language_probability,
        duration: result.duration,
        segments: result.segments,
        speakers: result.speakers,
        speaker_count: result.speaker_count,
        diarization_backend: result.diarization_backend,
        streamId,
      },
      'system',
      message
    );
  }

  private runTranscription(
    pythonPath: string,
    args: string[]
  ): Promise<TranscriptionResult & { error?: string }> {
    return new Promise(resolve => {
      const proc = spawn(pythonPath, args);

      let stdout = '';
      let stderr = '';

      proc.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });

      proc.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });

      proc.on('close', code => {
        if (code !== 0) {
          console.warn(`[TranscribeSpeechTool] Python exited with code ${code}`);
          resolve({
            error: stderr.trim() || `Transcription failed with code ${code}`,
            text: '',
            language: '',
            segments: [],
          });
          return;
        }

        try {
          const result = JSON.parse(stdout.trim()) as TranscriptionResult;
          if (result.error) {
            resolve({ ...result, text: '', language: '', segments: [] });
          } else {
            resolve(result);
          }
        } catch (parseError) {
          console.error('[TranscribeSpeechTool] Failed to parse output:', parseError);
          resolve({
            error: 'Failed to parse transcription output',
            text: '',
            language: '',
            segments: [],
          });
        }
      });

      proc.on('error', error => {
        console.error('[TranscribeSpeechTool] Process error:', error);
        resolve({ error: String(error), text: '', language: '', segments: [] });
      });
    });
  }
}
