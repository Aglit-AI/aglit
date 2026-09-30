import type { CallToolResult } from '@aglit-ai/types';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { inject, singleton } from 'tsyringe';
import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { SessionManager } from '../../../../core/session-manager';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

const execFileAsync = promisify(execFile);
const MAX_DURATION_MS = 30_000;
const CAPTURE_INTERVAL_MS = 250;

interface RecordingFrame {
  fileName: string;
  capturedAt: number;
}

interface ActiveRecording {
  agentId: string;
  sessionId: string;
  tabId: number;
  startedAt: number;
  directory: string;
  ffmpegBinary: string;
  frames: RecordingFrame[];
  active: boolean;
  error?: string;
  captureTask?: Promise<void>;
}

@singleton()
export class BrowserVideoRecordingTool extends BaseTool {
  private readonly recordings = new Map<string, ActiveRecording>();

  constructor(
    @inject('BrowserService') private readonly browserService: BrowserService,
    @inject('SessionManager') private readonly sessionManager: SessionManager
  ) {
    super();
  }

  get id(): string {
    return 'p1_browser';
  }

  get name(): string {
    return 'p1_browser';
  }

  validateArgs(args: Record<string, any>): void {
    if (
      !/^[1-9]\d*$/.test(String(args.tabId ?? '')) ||
      !Number.isSafeInteger(Number(args.tabId))
    ) {
      throw new Error('An explicit positive tabId is required for browser video recording');
    }
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as 'start_video_recording' | 'stop_video_recording';
    const tabId = Number(args.tabId);
    if (!context?.agentId || !context.sessionId) {
      return this.result(
        action,
        false,
        'Browser video recording requires agent and session context'
      );
    }
    const key = `${context.agentId}:${context.sessionId}`;
    try {
      return action === 'start_video_recording'
        ? await this.start(key, context.agentId, context.sessionId, tabId)
        : await this.stop(key, tabId);
    } catch (error) {
      return this.result(action, false, error instanceof Error ? error.message : String(error));
    }
  }

  private result(
    action: 'start_video_recording' | 'stop_video_recording',
    success: boolean,
    message: string,
    details: Record<string, unknown> = {}
  ): CallToolResult {
    const outcome = { action, success, ...(!success ? { error: message } : {}), ...details };
    return {
      content: [{ type: 'text', text: message }],
      isError: !success,
      structuredContent: outcome,
      _meta: outcome,
    };
  }

  private async captureFrame(recording: ActiveRecording): Promise<void> {
    const fileName = `frame-${String(recording.frames.length).padStart(5, '0')}.png`;
    const screenshot = await this.browserService.screenshot(
      recording.sessionId,
      path.join(recording.directory, fileName),
      { format: 'png', allowFocus: false, tabId: recording.tabId }
    );
    if (!screenshot.success || !screenshot.screenshotPath) {
      throw new Error(screenshot.error || 'The target tab did not return a screenshot');
    }
    const stats = await fs.promises.stat(screenshot.screenshotPath);
    if (stats.size === 0) {
      throw new Error('The target tab returned an empty frame');
    }
    recording.frames.push({ fileName, capturedAt: Date.now() });
  }

  private async captureUntilStopped(recording: ActiveRecording): Promise<void> {
    try {
      while (recording.active && Date.now() - recording.startedAt < MAX_DURATION_MS) {
        const nextCaptureAt = Date.now() + CAPTURE_INTERVAL_MS;
        await this.captureFrame(recording);
        if (recording.active) {
          await new Promise(resolve =>
            setTimeout(resolve, Math.max(0, nextCaptureAt - Date.now()))
          );
        }
      }
    } catch (error) {
      recording.error = error instanceof Error ? error.message : String(error);
    } finally {
      recording.active = false;
    }
  }

  private async start(
    key: string,
    agentId: string,
    sessionId: string,
    tabId: number
  ): Promise<CallToolResult> {
    if (this.recordings.has(key)) {
      return this.result(
        'start_video_recording',
        false,
        'Stop the existing session recording first'
      );
    }
    await this.browserService.ensureSessionForAgent({ sessionId, agentId, tabId });
    const ffmpegBinary = PathManager.getFfmpegBinaryPath();
    const directory = path.join(
      this.sessionManager.getSessionPath(agentId, sessionId),
      'browsers',
      String(tabId),
      'recordings',
      randomUUID()
    );
    await fs.promises.mkdir(directory, { recursive: true });
    const recording: ActiveRecording = {
      agentId,
      sessionId,
      tabId,
      startedAt: Date.now(),
      directory,
      ffmpegBinary,
      frames: [],
      active: true,
    };
    this.recordings.set(key, recording);
    try {
      await this.captureFrame(recording);
    } catch (error) {
      this.recordings.delete(key);
      await fs.promises.rm(directory, { recursive: true, force: true });
      throw error;
    }
    recording.captureTask = this.captureUntilStopped(recording);
    return this.result('start_video_recording', true, 'Recording the exact background tab', {
      tabId,
      startedAt: new Date(recording.startedAt).toISOString(),
      maxDurationMs: MAX_DURATION_MS,
    });
  }

  private async stop(key: string, tabId: number): Promise<CallToolResult> {
    const recording = this.recordings.get(key);
    if (!recording || recording.tabId !== tabId) {
      return this.result('stop_video_recording', false, 'No recording owns this exact tab');
    }
    recording.active = false;
    await recording.captureTask;
    this.recordings.delete(key);
    try {
      if (recording.error) {
        throw new Error(`Browser frame capture failed: ${recording.error}`);
      }
      if (recording.frames.length < 2) {
        throw new Error('Recording needs at least two captured frames');
      }
      const manifest = recording.frames.flatMap((frame, index) => [
        `file '${frame.fileName}'`,
        `duration ${Math.max(0.1, ((recording.frames[index + 1]?.capturedAt ?? Date.now()) - frame.capturedAt) / 1000)}`,
      ]);
      manifest.push(`file '${recording.frames[recording.frames.length - 1].fileName}'`);
      await fs.promises.writeFile(
        path.join(recording.directory, 'frames.txt'),
        manifest.join('\n')
      );
      const videoPath = path.join(
        path.dirname(recording.directory),
        `${path.basename(recording.directory)}.mp4`
      );
      await execFileAsync(
        recording.ffmpegBinary,
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          'frames.txt',
          '-vsync',
          'vfr',
          '-vf',
          'pad=ceil(iw/2)*2:ceil(ih/2)*2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '28',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          videoPath,
        ],
        { cwd: recording.directory, timeout: 60_000, maxBuffer: 1024 * 1024 }
      );
      const videoAssetUri = this.browserService.toSessionAssetUri(videoPath);
      if (!videoAssetUri) {
        throw new Error('The completed video is outside session-scoped assets');
      }
      await fs.promises.rm(recording.directory, { recursive: true, force: true });
      const details = {
        tabId,
        filePath: videoPath,
        videoAssetUri,
        frameCount: recording.frames.length,
        durationMs: Date.now() - recording.startedAt,
      };
      return {
        ...this.result('stop_video_recording', true, 'Saved tab-scoped browser video', details),
        content: [
          { type: 'text', text: 'Saved tab-scoped browser video' },
          { type: 'resource_link', name: 'Browser video', uri: videoAssetUri },
        ],
      };
    } catch (error) {
      await fs.promises.rm(recording.directory, { recursive: true, force: true });
      throw error;
    }
  }
}
