import { ChildProcess, execFile, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import { inject, singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { withWindowsHideSpawn } from '../../utils/subprocess';
import { DesktopService } from './desktop-automation-service';

interface AudioCaptureResponse {
  type: 'success' | 'error';
  requestId: string;
  message?: string;
  error?: string;
  data?: {
    outputPath?: string;
    systemPath?: string;
    micPath?: string;
    durationSeconds?: number;
    isRecording?: boolean;
  };
}

interface AudioRecordingState {
  sessionId: string;
  employeeId?: string;
  recordingId: string;
  startTime: number;
  outputPath: string;
  speakerOutputPath?: string;
  microphoneOutputPath?: string;
  captureMicrophoneAudio: boolean;
  captureSpeakerAudio: boolean;
  platform: NodeJS.Platform;
  backend?: 'wasapi' | 'ffmpeg' | 'mac-helper';
  process?: ChildProcess;
}

export interface StartAudioRecordingOptions {
  sessionId: string;
  employeeId?: string;
  filename?: string;
  captureMicrophoneAudio?: boolean;
  captureSpeakerAudio?: boolean;
}

export interface StartAudioRecordingResult {
  recordingId: string;
  sessionId: string;
  outputPath: string;
  speakerAudioPath?: string;
  microphoneAudioPath?: string;
  sessionAssetUri?: string;
  startTime: string;
  captureMicrophoneAudio: boolean;
  captureSpeakerAudio: boolean;
}

export interface StopAudioRecordingResult {
  recordingId: string;
  sessionId: string;
  outputPath: string;
  speakerAudioPath?: string;
  microphoneAudioPath?: string;
  sessionAssetUri?: string;
  startTime: string;
  endTime: string;
  durationSeconds: number;
}

class AudioCaptureHelperClient {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private logStream: fs.WriteStream | null = null;
  private attemptedAutoBuild = false;
  private pendingRequests = new Map<
    string,
    {
      resolve: (value: AudioCaptureResponse) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  async startCapture(options: {
    outputPath: string;
    appBundleId?: string;
    captureMicrophone?: boolean;
    captureSpeaker?: boolean;
  }): Promise<AudioCaptureResponse> {
    await this.ensureHelperProcess();
    const requestId = randomUUID();

    return await this.sendCommand({
      type: 'start',
      requestId,
      outputPath: options.outputPath,
      appBundleId: options.appBundleId,
      captureMicrophone: options.captureMicrophone,
      captureSpeaker: options.captureSpeaker,
    });
  }

  async stopCapture(): Promise<AudioCaptureResponse> {
    if (!this.process) {
      return { type: 'success', requestId: 'none', message: 'No capture running' };
    }
    const requestId = randomUUID();
    return await this.sendCommand({ type: 'stop', requestId });
  }

  private async ensureHelperProcess(): Promise<void> {
    if (this.process && !this.process.killed) {
      return;
    }

    const helperPath = this.resolveHelperPath();

    return new Promise((resolve, reject) => {
      try {
        this.ensureLogStream();
        const child = spawn(
          helperPath,
          [],
          withWindowsHideSpawn({ stdio: ['pipe', 'pipe', 'pipe'] })
        );
        this.process = child;

        const stdoutStream = child.stdout;
        if (!stdoutStream) {
          reject(new Error('Audio helper stdout stream unavailable'));
          return;
        }
        const rlInterface = readline.createInterface({ input: stdoutStream });
        this.rl = rlInterface;

        rlInterface.on('line', line => {
          this.handleHelperLine(line);
        });

        child.stderr?.on('data', chunk => {
          this.logStream?.write(chunk);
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
          this.process = null;
          this.rl?.close();
          this.rl = null;
          this.closeLogStream();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  private async sendCommand(command: any): Promise<AudioCaptureResponse> {
    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin) {
        reject(new Error('Audio capture helper not running'));
        return;
      }

      const timer = setTimeout(() => {
        this.pendingRequests.delete(command.requestId);
        reject(new Error('Audio capture command timed out'));
      }, 30000);

      this.pendingRequests.set(command.requestId, { resolve, reject, timer });

      try {
        this.process.stdin.write(JSON.stringify(command) + '\n');
      } catch (error) {
        this.pendingRequests.delete(command.requestId);
        clearTimeout(timer);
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

      const pending = this.pendingRequests.get(response.requestId);
      if (pending) {
        this.pendingRequests.delete(response.requestId);
        clearTimeout(pending.timer);
        pending.resolve(response);
      }
    } catch (error) {
      console.warn('[AudioCapture] Failed to parse response:', line);
    }
  }

  private resolveHelperPath(): string {
    const workspaceRoot = PathManager.findWorkspaceRoot();
    const candidates = [
      ...(workspaceRoot
        ? [
            path.join(
              workspaceRoot,
              'packages',
              'desktop-app',
              'native',
              'audio-capture-helper',
              '.build',
              'debug',
              'AudioCaptureHelper'
            ),
            path.join(
              workspaceRoot,
              'packages',
              'desktop-app',
              'native',
              'audio-capture-helper',
              '.build',
              'release',
              'AudioCaptureHelper'
            ),
          ]
        : []),
      // Development paths
      path.resolve(
        __dirname,
        '../../../../native/audio-capture-helper/.build/debug/AudioCaptureHelper'
      ),
      path.resolve(
        __dirname,
        '../../../../native/audio-capture-helper/.build/release/AudioCaptureHelper'
      ),
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/audio-capture-helper/.build/debug/AudioCaptureHelper'
      ),
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/audio-capture-helper/.build/release/AudioCaptureHelper'
      ),
      // Production path
      path.join(PathManager.getAppInstallationPath(), 'native/AudioCaptureHelper'),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    this.tryAutoBuildHelper(workspaceRoot);

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    throw new Error(
      'Audio capture helper not found. Build it with: cd packages/desktop-app/native/audio-capture-helper && swift build'
    );
  }

  private tryAutoBuildHelper(workspaceRoot: string | null): void {
    if (this.attemptedAutoBuild) {
      return;
    }
    this.attemptedAutoBuild = true;

    const helperDirCandidates = [
      workspaceRoot
        ? path.join(workspaceRoot, 'packages', 'desktop-app', 'native', 'audio-capture-helper')
        : null,
      path.resolve(__dirname, '../../../../native/audio-capture-helper'),
      path.resolve(process.cwd(), 'packages/desktop-app/native/audio-capture-helper'),
    ].filter((candidate): candidate is string => Boolean(candidate));

    const helperDir = helperDirCandidates.find(candidate =>
      fs.existsSync(path.join(candidate, 'Package.swift'))
    );
    if (!helperDir) {
      return;
    }

    try {
      execFileSync('swift', ['build', '-c', 'release'], {
        cwd: helperDir,
        stdio: 'pipe',
      });
      console.log(`[AudioCapture] Auto-built AudioCaptureHelper in ${helperDir}`);
    } catch (error) {
      console.warn('[AudioCapture] Failed to auto-build AudioCaptureHelper:', error);
    }
  }

  private ensureLogStream(): void {
    if (this.logStream) {
      return;
    }
    try {
      const logDir = PathManager.getHelperLogDirectory();
      fs.mkdirSync(logDir, { recursive: true });
      this.logStream = fs.createWriteStream(path.join(logDir, 'audio-capture-helper.log'), {
        flags: 'a',
      });
    } catch {
      this.logStream = null;
    }
  }

  private closeLogStream(): void {
    if (this.logStream) {
      this.logStream.end();
      this.logStream = null;
    }
  }
}

class WindowsAudioCaptureHelperClient {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private logStream: fs.WriteStream | null = null;
  private pendingRequests = new Map<
    string,
    {
      resolve: (value: AudioCaptureResponse) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  async startCapture(options: {
    outputPath: string;
    captureMicrophone?: boolean;
    captureSpeaker?: boolean;
  }): Promise<AudioCaptureResponse> {
    await this.ensureHelperProcess();
    const requestId = randomUUID();
    return await this.sendCommand({
      type: 'start',
      requestId,
      outputPath: options.outputPath,
      captureMicrophone: options.captureMicrophone,
      captureSpeaker: options.captureSpeaker,
    });
  }

  async stopCapture(): Promise<AudioCaptureResponse> {
    if (!this.process) {
      return { type: 'success', requestId: 'none', message: 'No capture running' };
    }
    const requestId = randomUUID();
    return await this.sendCommand({ type: 'stop', requestId });
  }

  private async ensureHelperProcess(): Promise<void> {
    if (this.process && !this.process.killed) {
      return;
    }

    const helperPath = this.resolveHelperPath();

    return new Promise((resolve, reject) => {
      try {
        this.ensureLogStream();
        const child = spawn(
          helperPath,
          [],
          withWindowsHideSpawn({ stdio: ['pipe', 'pipe', 'pipe'] })
        );
        this.process = child;

        const stdoutStream = child.stdout;
        if (!stdoutStream) {
          reject(new Error('Audio helper stdout stream unavailable'));
          return;
        }
        const rlInterface = readline.createInterface({ input: stdoutStream });
        this.rl = rlInterface;

        rlInterface.on('line', line => {
          this.handleHelperLine(line);
        });

        child.stderr?.on('data', chunk => {
          this.logStream?.write(chunk);
          const text = chunk?.toString?.();
          if (text && text.trim().length > 0) {
            console.log('[WindowsAudioCapture] stderr:', text.trim());
          }
        });

        child.once('error', error => {
          reject(error);
        });

        child.once('spawn', () => {
          resolve();
        });

        child.once('exit', () => {
          this.process = null;
          this.rl?.close();
          this.rl = null;
          this.closeLogStream();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  private async sendCommand(command: any): Promise<AudioCaptureResponse> {
    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin) {
        reject(new Error('Windows audio capture helper not running'));
        return;
      }

      const timer = setTimeout(() => {
        this.pendingRequests.delete(command.requestId);
        reject(new Error('Windows audio capture command timed out'));
      }, 30000);

      this.pendingRequests.set(command.requestId, { resolve, reject, timer });

      try {
        this.process.stdin.write(JSON.stringify(command) + '\n');
      } catch (error) {
        this.pendingRequests.delete(command.requestId);
        clearTimeout(timer);
        reject(error as Error);
      }
    });
  }

  private handleHelperLine(line: string): void {
    try {
      const response = JSON.parse(line) as AudioCaptureResponse;

      if (!response.requestId) {
        console.warn('[WindowsAudioCapture] Response without requestId:', line);
        return;
      }

      const pending = this.pendingRequests.get(response.requestId);
      if (pending) {
        this.pendingRequests.delete(response.requestId);
        clearTimeout(pending.timer);
        pending.resolve(response);
      }
    } catch (error) {
      console.warn('[WindowsAudioCapture] Failed to parse response:', line);
    }
  }

  private resolveHelperPath(): string {
    const workspaceRoot = PathManager.findWorkspaceRoot();
    const workspaceCandidate = workspaceRoot
      ? path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-audio-capture-helper',
          'bin',
          'Release',
          'net8.0',
          'WindowsAudioCaptureHelper.exe'
        )
      : null;
    const workspacePublishCandidate = workspaceRoot
      ? path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'native',
          'windows-audio-capture-helper',
          'bin',
          'Release',
          'net8.0',
          'win-x64',
          'publish',
          'WindowsAudioCaptureHelper.exe'
        )
      : null;

    const candidates = [
      ...(workspacePublishCandidate ? [workspacePublishCandidate] : []),
      path.resolve(
        __dirname,
        '../../../../native/windows-audio-capture-helper/bin/Debug/net8.0/WindowsAudioCaptureHelper.exe'
      ),
      path.resolve(
        __dirname,
        '../../../../native/windows-audio-capture-helper/bin/Release/net8.0/WindowsAudioCaptureHelper.exe'
      ),
      ...(workspaceCandidate ? [workspaceCandidate] : []),
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/windows-audio-capture-helper/bin/Release/net8.0/win-x64/publish/WindowsAudioCaptureHelper.exe'
      ),
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/windows-audio-capture-helper/bin/Debug/net8.0/WindowsAudioCaptureHelper.exe'
      ),
      path.resolve(
        process.cwd(),
        'packages/desktop-app/native/windows-audio-capture-helper/bin/Release/net8.0/WindowsAudioCaptureHelper.exe'
      ),
      path.join(PathManager.getAppInstallationPath(), 'native/WindowsAudioCaptureHelper.exe'),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    throw new Error(
      'Windows audio capture helper not found. Build it with: dotnet build packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj'
    );
  }

  private ensureLogStream(): void {
    if (this.logStream) {
      return;
    }
    try {
      const logDir = PathManager.getHelperLogDirectory();
      fs.mkdirSync(logDir, { recursive: true });
      this.logStream = fs.createWriteStream(path.join(logDir, 'windows-audio-capture-helper.log'), {
        flags: 'a',
      });
    } catch {
      this.logStream = null;
    }
  }

  private closeLogStream(): void {
    if (this.logStream) {
      this.logStream.end();
      this.logStream = null;
    }
  }
}

@singleton()
export class AudioRecordingService {
  private readonly recordings = new Map<string, AudioRecordingState>();
  private readonly helperClient = new AudioCaptureHelperClient();
  private readonly windowsHelperClient = new WindowsAudioCaptureHelperClient();
  private readonly execFileAsync = promisify(execFile);

  constructor(@inject(DesktopService) private readonly desktopService: DesktopService) {}

  getRecording(sessionId: string): AudioRecordingState | null {
    return this.recordings.get(sessionId) ?? null;
  }

  async startRecording(options: StartAudioRecordingOptions): Promise<StartAudioRecordingResult> {
    const sessionId = options.sessionId;
    const employeeId = options.employeeId;
    const captureMicrophoneAudio = options.captureMicrophoneAudio !== false;
    const captureSpeakerAudio = options.captureSpeakerAudio !== false;

    if (!captureMicrophoneAudio && !captureSpeakerAudio) {
      throw new Error('At least one of captureMicrophoneAudio or captureSpeakerAudio must be true');
    }

    if (this.recordings.has(sessionId)) {
      throw new Error('An audio recording is already in progress for this session');
    }

    const outputPath = this.resolveOutputPath(sessionId, employeeId, options.filename);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const recordingId = randomUUID().slice(0, 8);

    if (process.platform === 'darwin' && this.recordings.size > 0) {
      throw new Error('Only one audio recording can run at a time on macOS');
    }

    const state: AudioRecordingState = {
      sessionId,
      employeeId,
      recordingId,
      startTime: Date.now(),
      outputPath,
      captureMicrophoneAudio,
      captureSpeakerAudio,
      platform: process.platform,
    };

    if (process.platform === 'win32') {
      try {
        await this.startWindowsNativeRecording(state);
      } catch (error) {
        console.warn(
          '[AudioRecording] Native Windows capture failed, falling back to ffmpeg:',
          error
        );
        state.process = await this.startWindowsRecording(state);
        state.backend = 'ffmpeg';
      }
    } else if (process.platform === 'darwin') {
      await this.startMacRecording(state);
      state.backend = 'mac-helper';
    } else {
      throw new Error(`Audio recording is not supported on ${process.platform}`);
    }

    this.recordings.set(sessionId, state);

    const sessionAssetUri = employeeId
      ? this.desktopService.generateSessionAssetUri(sessionId, employeeId, path.basename(outputPath))
      : undefined;

    return {
      recordingId,
      sessionId,
      outputPath: state.outputPath,
      speakerAudioPath: state.speakerOutputPath,
      microphoneAudioPath: state.microphoneOutputPath,
      sessionAssetUri,
      startTime: new Date(state.startTime).toISOString(),
      captureMicrophoneAudio,
      captureSpeakerAudio,
    };
  }

  async stopRecording(sessionId: string): Promise<StopAudioRecordingResult> {
    const state = this.recordings.get(sessionId);
    if (!state) {
      throw new Error('No active audio recording for this session');
    }

    if (state.platform === 'win32') {
      if (state.backend === 'wasapi') {
        await this.stopWindowsNativeRecording(state);
      } else {
        await this.stopWindowsRecording(state);
      }
    } else if (state.platform === 'darwin') {
      await this.stopMacRecording(state);
    }

    this.recordings.delete(sessionId);

    const durationSeconds = Math.round((Date.now() - state.startTime) / 1000);
    const sessionAssetUri = state.employeeId
      ? this.desktopService.generateSessionAssetUri(
          sessionId,
          state.employeeId,
          path.basename(state.outputPath)
        )
      : undefined;

    return {
      recordingId: state.recordingId,
      sessionId,
      outputPath: state.outputPath,
      speakerAudioPath: state.speakerOutputPath,
      microphoneAudioPath: state.microphoneOutputPath,
      sessionAssetUri,
      startTime: new Date(state.startTime).toISOString(),
      endTime: new Date().toISOString(),
      durationSeconds,
    };
  }

  private resolveOutputPath(sessionId: string, employeeId?: string, filename?: string): string {
    const extension = 'wav';
    const resolvedFilename = filename
      ? `${filename}.${extension}`
      : this.generateTimestampedFilename('audio-recording', extension);
    const sessionFolder = employeeId
      ? this.desktopService.getSessionFolderPath(sessionId, employeeId)
      : null;
    const baseFolder = sessionFolder ?? path.join(os.homedir(), 'Desktop');
    return path.join(baseFolder, resolvedFilename);
  }

  private generateTimestampedFilename(prefix: string, extension: string): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${prefix}-${timestamp}.${extension}`;
  }

  private async startWindowsRecording(state: AudioRecordingState): Promise<ChildProcess> {
    const audioDevices = await this.listWindowsAudioDevices();
    const micDevice = state.captureMicrophoneAudio ? this.pickMicrophoneDevice(audioDevices) : null;
    const systemDevice = state.captureSpeakerAudio
      ? this.pickSystemAudioDevice(audioDevices)
      : null;

    const audioInputs: string[] = [];
    let audioInputCount = 0;

    if (state.captureSpeakerAudio) {
      if (!systemDevice) {
        throw new Error(
          'No system audio loopback device found. Enable "Stereo Mix" in Windows sound settings or install a virtual audio cable (e.g. VB-CABLE) to capture speaker output.'
        );
      }
      audioInputs.push('-thread_queue_size', '512', '-f', 'dshow', '-i', `audio=${systemDevice}`);
      audioInputCount += 1;
    }

    if (state.captureMicrophoneAudio) {
      if (micDevice) {
        audioInputs.push('-thread_queue_size', '512', '-f', 'dshow', '-i', `audio=${micDevice}`);
        audioInputCount += 1;
      }
    }

    if (audioInputCount === 0) {
      throw new Error('No audio devices available for recording');
    }

    const filterComplex =
      audioInputCount > 1
        ? `[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=2[a]`
        : null;
    const audioMap = audioInputCount > 1 ? '[a]' : '0:a';

    const ffmpegArgs = [
      '-y',
      ...audioInputs,
      ...(filterComplex ? ['-filter_complex', filterComplex] : []),
      '-map',
      audioMap,
      '-c:a',
      'pcm_s16le',
      '-ar',
      '44100',
      '-ac',
      '2',
      state.outputPath,
    ];

    const ffmpegBinary = PathManager.getFfmpegBinaryPath();
    console.log(`[AudioRecording] Command: ${ffmpegBinary} ${ffmpegArgs.join(' ')}`);

    const recordingProcess = spawn(ffmpegBinary, ffmpegArgs, {
      detached: false,
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });

    const spawnError: Error | null = await new Promise(resolve => {
      let settled = false;
      recordingProcess.once('error', err => {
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

    return recordingProcess;
  }

  private async startWindowsNativeRecording(state: AudioRecordingState): Promise<void> {
    const response = await this.windowsHelperClient.startCapture({
      outputPath: state.outputPath,
      captureMicrophone: state.captureMicrophoneAudio,
      captureSpeaker: state.captureSpeakerAudio,
    });

    if (response.type === 'error') {
      throw new Error(response.error || 'Failed to start Windows audio capture');
    }

    if (response.data?.systemPath) {
      state.speakerOutputPath = response.data.systemPath;
    }
    if (response.data?.micPath) {
      state.microphoneOutputPath = response.data.micPath;
    }
    if (response.data?.outputPath) {
      state.outputPath = response.data.outputPath;
    }

    state.backend = 'wasapi';
  }

  private async stopWindowsNativeRecording(state: AudioRecordingState): Promise<void> {
    const response = await this.windowsHelperClient.stopCapture();
    if (response.type === 'error') {
      throw new Error(response.error || 'Failed to stop Windows audio capture');
    }

    if (response.data?.systemPath) {
      state.speakerOutputPath = response.data.systemPath;
    }
    if (response.data?.micPath) {
      state.microphoneOutputPath = response.data.micPath;
    }
    if (response.data?.outputPath) {
      state.outputPath = response.data.outputPath;
    }

    const expectedPaths = [
      state.captureSpeakerAudio ? state.speakerOutputPath : undefined,
      state.captureMicrophoneAudio ? state.microphoneOutputPath : undefined,
      state.outputPath,
    ].filter((value): value is string => Boolean(value));

    if (expectedPaths.length === 0) {
      throw new Error('Audio recording failed to capture audio');
    }

    for (const filePath of expectedPaths) {
      if (!fs.existsSync(filePath)) {
        throw new Error('Audio recording failed to capture audio');
      }
      const size = fs.statSync(filePath).size;
      if (size < 512) {
        throw new Error('Audio recording failed to capture audio');
      }
    }
  }

  private async stopWindowsRecording(state: AudioRecordingState): Promise<void> {
    const processHandle = state.process;
    if (!processHandle) {
      return;
    }

    if (processHandle.stdin && !processHandle.killed) {
      try {
        processHandle.stdin.write('q');
      } catch {
        // ignore
      }
    }

    await new Promise(resolve => setTimeout(resolve, 800));

    if (processHandle.exitCode === null) {
      try {
        processHandle.kill('SIGTERM');
      } catch {
        // ignore
      }
    }

    await new Promise(resolve => setTimeout(resolve, 500));

    if (!fs.existsSync(state.outputPath)) {
      throw new Error('Audio recording failed to capture audio');
    }

    const size = fs.statSync(state.outputPath).size;
    if (size < 512) {
      throw new Error('Audio recording failed to capture audio');
    }
  }

  private async startMacRecording(state: AudioRecordingState): Promise<void> {
    const response = await this.helperClient.startCapture({
      outputPath: state.outputPath,
      captureMicrophone: state.captureMicrophoneAudio,
      captureSpeaker: state.captureSpeakerAudio,
    });

    if (response.type === 'error') {
      throw new Error(response.error || 'Failed to start audio capture');
    }

    if (response.data?.systemPath) {
      state.speakerOutputPath = response.data.systemPath;
    }
    if (response.data?.micPath) {
      state.microphoneOutputPath = response.data.micPath;
    }
    if (response.data?.outputPath) {
      state.outputPath = response.data.outputPath;
    }
  }

  private async stopMacRecording(state: AudioRecordingState): Promise<void> {
    const response = await this.helperClient.stopCapture();
    if (response.type === 'error') {
      throw new Error(response.error || 'Failed to stop audio capture');
    }

    if (response.data?.systemPath) {
      state.speakerOutputPath = response.data.systemPath;
    }
    if (response.data?.micPath) {
      state.microphoneOutputPath = response.data.micPath;
    }
    if (response.data?.outputPath) {
      state.outputPath = response.data.outputPath;
    }
  }

  private async listWindowsAudioDevices(): Promise<string[]> {
    let output = '';
    try {
      const result = await this.execFileAsync(
        'ffmpeg',
        ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
        { windowsHide: true }
      );
      output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    } catch (error: any) {
      output = (error?.stderr || error?.stdout || '').toString();
    }

    const matches = Array.from(output.matchAll(/\"([^\"]+)\"\s*\(audio\)/g)) as RegExpMatchArray[];
    return matches.map(match => match[1]).filter((value): value is string => Boolean(value));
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
