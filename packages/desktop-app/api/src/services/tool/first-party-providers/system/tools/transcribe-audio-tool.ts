import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { container } from 'tsyringe';

import { CallToolResult, WELL_KNOWN_APP_IDS, FileFrame, LiveStream } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  transcribeAudio,
  transcribeAudioWithDiarization,
  transcribeAudioStreaming,
  WhisperTranscriptionSegment,
} from '../../../../stt-bridge';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { createTextAssetEventMetadata } from '../../file/file-tool-service';
import { PathManager } from '../../../../../utils/path-manager';

interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: Array<{
    start: number;
    end: number;
    word: string;
    speaker?: string;
    probability?: number;
  }>;
}

interface TranscriptionResult {
  text: string;
  language?: string;
  language_probability?: number;
  duration?: number;
  segments: TranscriptionSegment[];
  speakers?: string[];
  speaker_count?: number;
  diarization_backend?: string;
  error?: string;
}

// Interface for tracking transcript lines in the live stream
interface TranscriptLine {
  speaker: string;
  text: string;
  timestamp: number;
}

/**
 * Audio transcription tool (file-only).
 * Uses diarization by default to support multiple speakers.
 */
export class TranscribeAudioTool extends BaseTool {
  get id(): string {
    return 'office_transcribe';
  }

  get name(): string {
    return 'office_transcribe';
  }

  get displayName(): string {
    return 'Transcribe Audio';
  }

  get description(): string {
    return `Transcribe audio to text with multi-speaker diarization (MLX on Apple Silicon).

**File Mode:** Pass audio_path to transcribe an existing file.
**Note:** Diarization is enabled by default; set diarize=false to disable.
**Output:** Transcripts are written to a text file and opened by default; live streaming is on by default.
**Labels:** If the filename contains "-mic" or "-system", the transcript is prefixed with "Microphone" or "Speaker".
**Timestamps:** Enabled by default (set include_timestamps=false to disable).
**Word Boundaries:** In diarization mode, each segment can include per-word timestamps in \`segments[].words[]\` (use \`word_timestamps=false\` to omit).

Use the audio recording tools to capture microphone/speaker audio before transcribing.`;
  }

  get shortDescription(): string {
    return 'Transcribe audio with diarization and word timestamps';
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

      if (action) {
        return this.createErrorResult(
          `Unknown action: ${action}. Use action='file' or omit action for file transcription.`,
          { windowId: 'system' }
        );
      }

      return await this.transcribeFile(args, context);
    } catch (error: any) {
      console.error('[TranscribeAudioTool] Error:', error);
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
    summary?: string,
    filePath?: string,
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): Promise<void> {
    const controller = this.getLiveStreamController();
    if (!controller) {
      return;
    }

    const now = Date.now();
    const content = this.buildTranscriptContent(transcriptLines, options);
    const windowId = filePath || streamId;
    const windowName = filePath ? path.basename(filePath) : 'Live Transcript';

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
      windowId,
      windowName,
      timestamp: now,
      createdAt: now,
      status,
      frames: [frame],
    };

    await controller.publishEvent(agentId, sessionId, event);
    await controller.persistStreamSnapshot({
      agentId,
      sessionId,
      streamId,
      streamType: 'file',
      snapshot: event,
    });
  }

  private buildTranscriptContent(
    lines: TranscriptLine[],
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    if (lines.length === 0) {
      return '(Listening...)\n';
    }

    return this.formatTranscriptLines(lines, options) + '\n';
  }

  private formatTranscriptWithSpeakers(
    transcription: TranscriptionResult | null,
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    if (!transcription?.segments || transcription.segments.length === 0) {
      return transcription?.text || '';
    }

    return this.formatSegmentsAsTranscript(transcription.segments, options);
  }

  // ========== File Transcription Mode ==========

  private async transcribeFile(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const {
      audio_path,
      model = 'base',
      language,
      num_speakers,
      live_stream = true,
      diarize,
      include_timestamps = true,
      word_timestamps = true,
      source_label,
      write_to_file,
      transcript_path,
      open_file,
    } = args;

    const shouldDiarize = diarize !== false;
    const shouldWriteFile = write_to_file !== false;
    // Default to no physical app launch; only open the transcript when explicitly requested.
    const shouldOpenFile = shouldWriteFile && open_file === true;

    const agentId = context?.agentId;
    const sessionId = context?.sessionId;

    if (!audio_path || typeof audio_path !== 'string') {
      return this.createErrorResult('audio_path parameter is required', { windowId: 'system' });
    }

    const resolvedPath = audio_path.startsWith('~/')
      ? path.join(os.homedir(), audio_path.slice(2))
      : audio_path;

    if (!fs.existsSync(resolvedPath)) {
      return this.createErrorResult(`Audio file not found: ${resolvedPath}`, {
        windowId: 'system',
      });
    }

    const transcriptPath = shouldWriteFile
      ? this.resolveTranscriptPath(resolvedPath, transcript_path, agentId, sessionId)
      : undefined;

    const streamId = live_stream ? `transcript-file-${randomUUID().slice(0, 8)}` : undefined;
    const resolvedSourceLabel =
      typeof source_label === 'string' && source_label.trim().length > 0
        ? source_label.trim()
        : this.inferSourceLabel(resolvedPath);
    const formatOptions = {
      sourceLabel: resolvedSourceLabel,
      includeTimestamps: include_timestamps,
    };

    if (streamId && agentId && sessionId) {
      await this.publishTranscriptStream(
        agentId,
        sessionId,
        streamId,
        [],
        'running',
        `Transcribing ${path.basename(resolvedPath)}...`,
        transcriptPath,
        formatOptions
      );
      console.log(`[TranscribeAudio] Live stream started for file: ${streamId}`);
    }

    if (!shouldDiarize && live_stream) {
      const transcriptLines: TranscriptLine[] = [];
      let detectedLanguage: string | undefined;
      let audioDuration: number | undefined;
      let lastFileWriteAt = 0;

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

            if (shouldWriteFile && transcriptPath) {
              const now = Date.now();
              if (now - lastFileWriteAt > 200) {
                this.writeTranscriptFile(
                  transcriptPath,
                  this.buildTranscriptContent(transcriptLines, formatOptions)
                );
                lastFileWriteAt = now;
              }
            }

            if (streamId && agentId && sessionId) {
              this.publishTranscriptStream(
                agentId,
                sessionId,
                streamId,
                transcriptLines,
                'running',
                `Transcribing... (${transcriptLines.length} segments)`,
                transcriptPath,
                formatOptions
              ).catch(console.warn);
            }
          },
          onDone: () => {
            // no-op
          },
        }
      );

      if (streamResult.error) {
        if (streamId && agentId && sessionId) {
          await this.publishTranscriptStream(
            agentId,
            sessionId,
            streamId,
            [{ speaker: 'Error', text: streamResult.error, timestamp: Date.now() }],
            'ended',
            'Transcription failed',
            transcriptPath
          );
        }
        return this.createErrorResult(streamResult.error, { windowId: 'system' });
      }

      if (streamId && agentId && sessionId) {
        await this.publishTranscriptStream(
          agentId,
          sessionId,
          streamId,
          transcriptLines,
          'ended',
          `Transcription complete (${transcriptLines.length} segments)`,
          transcriptPath,
          formatOptions
        );
        console.log(`[TranscribeAudio] Live stream ended: ${streamId}`);
      }

      const transcriptText = this.formatTranscriptLines(transcriptLines, formatOptions);
      const fullText = transcriptLines.map(line => line.text).join(' ');
      const duration = audioDuration ? `${audioDuration.toFixed(1)}s` : 'unknown';

      let assetEvent: ReturnType<typeof createTextAssetEventMetadata> | undefined;
      if (shouldWriteFile && transcriptPath) {
        this.writeTranscriptFile(transcriptPath, transcriptText);
        assetEvent = this.createTranscriptAssetEvent(transcriptPath, transcriptText, {
          durationSeconds: audioDuration,
          segmentCount: transcriptLines.length,
        });
      }

      if (shouldOpenFile && transcriptPath) {
        await this.openTranscriptFile(transcriptPath);
      }

      const message = [
        `**Transcription Complete**`,
        '',
        `- Language: ${detectedLanguage || 'auto-detected'}`,
        `- Duration: ${duration}`,
        `- Segments: ${transcriptLines.length}`,
        '',
        '**Text:**',
        '',
        transcriptText || '(No speech detected)',
      ].join('\n');

      const toolResult = this.createSuccessResult(
        {
          success: true,
          text: fullText,
          language: detectedLanguage,
          duration: audioDuration,
          segments: transcriptLines.map((line, index) => ({
            start: line.timestamp / 1000,
            end: transcriptLines[index + 1]?.timestamp / 1000 || (line.timestamp + 5000) / 1000,
            text: line.text,
          })),
          streamId,
          transcript_path: transcriptPath,
        },
        'system',
        message
      );

      if (transcriptPath) {
        (toolResult._meta as any).filePath = transcriptPath;
        (toolResult._meta as any).transcriptPath = transcriptPath;
        if (assetEvent) {
          (toolResult._meta as any).assetEvent = assetEvent;
        }
      }

      return toolResult;
    }

    if (!shouldDiarize) {
      const result = await transcribeAudio(resolvedPath, { model, language });

      if (result.error || !result.data) {
        const errorMessage = result.error || 'Transcription failed';
        if (streamId && agentId && sessionId) {
          await this.publishTranscriptStream(
            agentId,
            sessionId,
            streamId,
            [{ speaker: 'Error', text: errorMessage, timestamp: Date.now() }],
            'ended',
            'Transcription failed',
            transcriptPath
          );
        }
        return this.createErrorResult(errorMessage, { windowId: 'system' });
      }

      const transcription = result.data as TranscriptionResult;
      const duration = transcription.duration ? `${transcription.duration.toFixed(1)}s` : 'unknown';
      const formattedTranscript = this.formatSegmentsAsTranscript(
        transcription.segments || [],
        formatOptions
      );
      const transcriptText = formattedTranscript || transcription.text || '';

      let assetEvent: ReturnType<typeof createTextAssetEventMetadata> | undefined;
      if (shouldWriteFile && transcriptPath) {
        this.writeTranscriptFile(transcriptPath, transcriptText);
        assetEvent = this.createTranscriptAssetEvent(transcriptPath, transcriptText, {
          durationSeconds: transcription.duration,
          segmentCount: transcription.segments?.length ?? 0,
        });
      }

      if (shouldOpenFile && transcriptPath) {
        await this.openTranscriptFile(transcriptPath);
      }

      const message = [
        `**Transcription Complete**`,
        '',
        `- Language: ${transcription.language || 'auto-detected'}`,
        `- Duration: ${duration}`,
        `- Segments: ${transcription.segments?.length || 0}`,
        '',
        '**Text:**',
        '',
        transcriptText || '(No speech detected)',
      ].join('\n');

      const toolResult = this.createSuccessResult(
        {
          success: true,
          text: transcription.text,
          language: transcription.language,
          language_probability: transcription.language_probability,
          duration: transcription.duration,
          segments: transcription.segments,
          streamId,
          transcript_path: transcriptPath,
        },
        'system',
        message
      );

      if (transcriptPath) {
        (toolResult._meta as any).filePath = transcriptPath;
        (toolResult._meta as any).transcriptPath = transcriptPath;
        if (assetEvent) {
          (toolResult._meta as any).assetEvent = assetEvent;
        }
      }

      return toolResult;
    }

    const diarizeResult = await transcribeAudioWithDiarization(resolvedPath, {
      model,
      numSpeakers: num_speakers,
      language,
    });

    if (diarizeResult.error || !diarizeResult.data) {
      const errorMessage = diarizeResult.error || 'Transcription failed';
      if (streamId && agentId && sessionId) {
        await this.publishTranscriptStream(
          agentId,
          sessionId,
          streamId,
          [{ speaker: 'Error', text: errorMessage, timestamp: Date.now() }],
          'ended',
          'Transcription failed',
          transcriptPath
        );
      }
      return this.createErrorResult(errorMessage, { windowId: 'system' });
    }

    const transcription = diarizeResult.data as TranscriptionResult;

    if (word_timestamps === false && Array.isArray(transcription.segments)) {
      transcription.segments = transcription.segments.map(({ words, ...segment }) => segment);
    }

    if (streamId && agentId && sessionId && transcription.segments) {
      const transcriptLines: TranscriptLine[] = transcription.segments.map(segment => ({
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
        `Transcription complete (${transcription.speaker_count || 1} speakers)`,
        transcriptPath,
        formatOptions
      );
      console.log(`[TranscribeAudio] Live stream ended: ${streamId}`);
    }

    const duration = transcription.duration ? `${transcription.duration.toFixed(1)}s` : 'unknown';
    const speakerInfo = transcription.speaker_count
      ? ` (${transcription.speaker_count} speakers detected)`
      : '';

    const formattedTranscript = this.formatTranscriptWithSpeakers(transcription, formatOptions);
    const transcriptText = formattedTranscript || transcription.text || '';

    let assetEvent: ReturnType<typeof createTextAssetEventMetadata> | undefined;
    if (shouldWriteFile && transcriptPath) {
      this.writeTranscriptFile(transcriptPath, transcriptText);
      assetEvent = this.createTranscriptAssetEvent(transcriptPath, transcriptText, {
        durationSeconds: transcription.duration,
        segmentCount: transcription.segments?.length ?? 0,
        speakerCount: transcription.speaker_count,
      });
    }

    if (shouldOpenFile && transcriptPath) {
      await this.openTranscriptFile(transcriptPath);
    }

    const message = [
      `**Transcription Complete**${speakerInfo}`,
      '',
      `- Language: ${transcription.language || 'auto-detected'}`,
      `- Duration: ${duration}`,
      `- Segments: ${transcription.segments?.length || 0}`,
      `- Word boundaries: ${
        word_timestamps === false ? 'disabled (segments[].words omitted)' : 'enabled'
      }`,
      '',
      '**Text:**',
      '',
      transcriptText || '(No speech detected)',
    ].join('\n');

    const toolResult = this.createSuccessResult(
      {
        success: true,
        text: transcription.text,
        language: transcription.language,
        language_probability: transcription.language_probability,
        duration: transcription.duration,
        segments: transcription.segments,
        speakers: transcription.speakers,
        speaker_count: transcription.speaker_count,
        diarization_backend: transcription.diarization_backend,
        streamId,
        transcript_path: transcriptPath,
      },
      'system',
      message
    );

    if (transcriptPath) {
      (toolResult._meta as any).filePath = transcriptPath;
      (toolResult._meta as any).transcriptPath = transcriptPath;
      if (assetEvent) {
        (toolResult._meta as any).assetEvent = assetEvent;
      }
    }

    return toolResult;
  }

  private formatTranscriptLines(
    lines: TranscriptLine[],
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    if (!lines.length) {
      return '';
    }

    const speakerMap = new Map<string, string>();
    const result: string[] = [];
    let currentSpeaker = '';
    let currentText = '';
    let currentStart = 0;

    for (const line of lines) {
      const speaker = this.mapSpeakerLabel(line.speaker, speakerMap);
      const text = line.text?.trim();
      if (!text) continue;

      if (speaker !== currentSpeaker) {
        if (currentText) {
          result.push(
            `${this.formatLinePrefix(currentSpeaker, currentStart, options)}${currentText.trim()}`
          );
        }
        currentSpeaker = speaker;
        currentText = text;
        currentStart = line.timestamp;
      } else {
        currentText += ` ${text}`;
      }
    }

    if (currentText) {
      result.push(
        `${this.formatLinePrefix(currentSpeaker, currentStart, options)}${currentText.trim()}`
      );
    }

    return result.join('\n');
  }

  private formatSegmentsAsTranscript(
    segments: TranscriptionSegment[] | undefined,
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    if (!segments || segments.length === 0) {
      return '';
    }

    const normalized = this.normalizeSegments(segments);
    if (normalized.length === 0) {
      return '';
    }

    const speakerMap = new Map<string, string>();
    const result: string[] = [];
    let currentSpeaker = '';
    let currentText = '';
    let currentStart = 0;
    let currentEnd = 0;

    for (const segment of normalized) {
      const speaker = this.mapSpeakerLabel(segment.speaker, speakerMap);
      const text = segment.text?.trim();
      if (!text) continue;

      if (speaker !== currentSpeaker) {
        if (currentText) {
          result.push(
            `${this.formatSegmentPrefix(currentSpeaker, currentStart, currentEnd, options)}${currentText.trim()}`
          );
        }
        currentSpeaker = speaker;
        currentText = text;
        currentStart = segment.start;
        currentEnd = segment.end ?? segment.start;
      } else {
        currentText += ` ${text}`;
        currentEnd = segment.end ?? segment.start;
      }
    }

    if (currentText) {
      result.push(
        `${this.formatSegmentPrefix(currentSpeaker, currentStart, currentEnd, options)}${currentText.trim()}`
      );
    }

    return result.join('\n');
  }

  private normalizeSegments(segments: TranscriptionSegment[]): TranscriptionSegment[] {
    const sorted = segments
      .filter(
        segment => segment && typeof segment.start === 'number' && typeof segment.end === 'number'
      )
      .sort((a, b) => a.start - b.start || a.end - b.end);

    const output: TranscriptionSegment[] = [];
    const overlapPadding = 0.35;
    const duplicatePadding = 0.6;

    for (const segment of sorted) {
      const text = segment.text?.trim();
      if (!text) {
        continue;
      }

      const prev = output[output.length - 1];
      if (prev) {
        const prevSpeaker = prev.speaker?.trim() || 'UNKNOWN';
        const nextSpeaker = segment.speaker?.trim() || 'UNKNOWN';
        const sameSpeaker = prevSpeaker === nextSpeaker;
        const sameText = prev.text?.trim() === text;
        const overlapping = segment.start <= (prev.end ?? prev.start) + overlapPadding;
        const nearSameStart = Math.abs(segment.start - prev.start) <= overlapPadding;
        const nearSameEnd =
          prev.end !== undefined && segment.end !== undefined
            ? Math.abs(segment.end - prev.end) <= overlapPadding
            : false;
        const closeInTime = Math.abs(segment.start - prev.start) <= duplicatePadding;
        const likelyDuplicate =
          sameText && (overlapping || nearSameStart || nearSameEnd || closeInTime);
        const hasExplicitSpeakers = prevSpeaker !== 'UNKNOWN' || nextSpeaker !== 'UNKNOWN';

        if (likelyDuplicate && (sameSpeaker || !hasExplicitSpeakers)) {
          continue;
        }
      }

      output.push({ ...segment, text });
    }

    return output;
  }

  private mapSpeakerLabel(speaker: string | undefined, map: Map<string, string>): string {
    const normalized = speaker?.trim() || 'UNKNOWN';
    if (!map.has(normalized)) {
      map.set(normalized, `User ${map.size + 1}`);
    }
    return map.get(normalized) as string;
  }

  private formatLinePrefix(
    speakerLabel: string,
    timestampMs: number,
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    const source = options?.sourceLabel ? `${options.sourceLabel} ` : '';
    const time = options?.includeTimestamps ? `[${this.formatTimestamp(timestampMs / 1000)}] ` : '';
    return `${source}${speakerLabel} ${time}`.trimEnd() + ': ';
  }

  private formatSegmentPrefix(
    speakerLabel: string,
    start: number,
    end: number,
    options?: { sourceLabel?: string; includeTimestamps?: boolean }
  ): string {
    const source = options?.sourceLabel ? `${options.sourceLabel} ` : '';
    const time = options?.includeTimestamps
      ? `[${this.formatTimestamp(start)}-${this.formatTimestamp(end)}] `
      : '';
    return `${source}${speakerLabel} ${time}`.trimEnd() + ': ';
  }

  private formatTimestamp(seconds: number): string {
    if (!Number.isFinite(seconds)) {
      return '00:00.0';
    }
    const totalSeconds = Math.max(0, seconds);
    const minutes = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    const secText = secs.toFixed(1).padStart(4, '0');
    return `${minutes.toString().padStart(2, '0')}:${secText}`;
  }

  private inferSourceLabel(audioPath: string): string | undefined {
    const name = path.basename(audioPath).toLowerCase();
    if (name.includes('mic') || name.includes('microphone')) {
      return 'Microphone';
    }
    if (name.includes('system') || name.includes('speaker') || name.includes('loopback')) {
      return 'Speaker';
    }
    return undefined;
  }

  private resolveTranscriptPath(
    audioPath: string,
    transcriptPath: string | undefined,
    agentId?: string,
    sessionId?: string
  ): string {
    if (transcriptPath && typeof transcriptPath === 'string') {
      const trimmed = transcriptPath.trim();
      if (trimmed.startsWith('~/')) {
        return path.join(os.homedir(), trimmed.slice(2));
      }
      return path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
    }

    const baseName = path.basename(audioPath, path.extname(audioPath)) || 'transcript';
    const fileName = `${baseName}-transcript-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;

    if (agentId && sessionId) {
      const baseDir = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        'transcripts'
      );
      fs.mkdirSync(baseDir, { recursive: true });
      return path.join(baseDir, fileName);
    }

    return path.join(os.homedir(), 'Desktop', fileName);
  }

  private writeTranscriptFile(filePath: string, content: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content || '', 'utf8');
  }

  private createTranscriptAssetEvent(
    filePath: string,
    content: string,
    metadata: Record<string, unknown>
  ): ReturnType<typeof createTextAssetEventMetadata> {
    return createTextAssetEventMetadata({
      filePath,
      message: 'Transcription saved',
      content,
      format: 'plain',
      metadata: {
        operation: 'create',
        ...metadata,
      },
    });
  }

  private async openTranscriptFile(filePath: string): Promise<void> {
    try {
      const electron = await import('electron');
      const errorMessage = await electron.shell.openPath(filePath);
      if (errorMessage) {
        console.warn(`[TranscribeAudio] Failed to open transcript: ${errorMessage}`);
      }
    } catch (error) {
      console.warn('[TranscribeAudio] Failed to open transcript file', error);
    }
  }
}
