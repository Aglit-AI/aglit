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

interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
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

Use the audio recording tools to capture microphone/speaker audio before transcribing.`;
  }

  get shortDescription(): string {
    return 'Transcribe audio with multi-speaker diarization';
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
    summary?: string
  ): Promise<void> {
    const controller = this.getLiveStreamController();
    if (!controller) {
      return;
    }

    const now = Date.now();
    const content = this.buildTranscriptContent(transcriptLines);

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

    if (currentText) {
      result.push(`${currentSpeaker}: ${currentText.trim()}`);
    }

    return result.join('\n') + '\n';
  }

  private formatTranscriptWithSpeakers(transcription: TranscriptionResult | null): string {
    if (!transcription?.segments || transcription.segments.length === 0) {
      return transcription?.text || '';
    }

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

  // ========== File Transcription Mode ==========

  private async transcribeFile(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const {
      audio_path,
      model = 'base',
      language,
      num_speakers,
      live_stream = false,
      diarize,
    } = args;

    const shouldDiarize = diarize !== false;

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

    const streamId = live_stream ? `transcript-file-${randomUUID().slice(0, 8)}` : undefined;

    if (streamId && agentId && sessionId) {
      await this.publishTranscriptStream(
        agentId,
        sessionId,
        streamId,
        [],
        'running',
        `Transcribing ${path.basename(resolvedPath)}...`
      );
      console.log(`[TranscribeAudio] Live stream started for file: ${streamId}`);
    }

    if (!shouldDiarize && live_stream) {
      const transcriptLines: TranscriptLine[] = [];
      let detectedLanguage: string | undefined;
      let audioDuration: number | undefined;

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

            if (streamId && agentId && sessionId) {
              this.publishTranscriptStream(
                agentId,
                sessionId,
                streamId,
                transcriptLines,
                'running',
                `Transcribing... (${transcriptLines.length} segments)`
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
            'Transcription failed'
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
          `Transcription complete (${transcriptLines.length} segments)`
        );
        console.log(`[TranscribeAudio] Live stream ended: ${streamId}`);
      }

      const fullText = transcriptLines.map(line => line.text).join(' ');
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
          segments: transcriptLines.map((line, index) => ({
            start: line.timestamp / 1000,
            end: transcriptLines[index + 1]?.timestamp / 1000 || (line.timestamp + 5000) / 1000,
            text: line.text,
          })),
          streamId,
        },
        'system',
        message
      );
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
            'Transcription failed'
          );
        }
        return this.createErrorResult(errorMessage, { windowId: 'system' });
      }

      const transcription = result.data as TranscriptionResult;
      const duration = transcription.duration ? `${transcription.duration.toFixed(1)}s` : 'unknown';

      const message = [
        `**Transcription Complete**`,
        '',
        `- Language: ${transcription.language || 'auto-detected'}`,
        `- Duration: ${duration}`,
        `- Segments: ${transcription.segments?.length || 0}`,
        '',
        '**Text:**',
        '',
        transcription.text || '(No speech detected)',
      ].join('\n');

      return this.createSuccessResult(
        {
          success: true,
          text: transcription.text,
          language: transcription.language,
          language_probability: transcription.language_probability,
          duration: transcription.duration,
          segments: transcription.segments,
          streamId,
        },
        'system',
        message
      );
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
          'Transcription failed'
        );
      }
      return this.createErrorResult(errorMessage, { windowId: 'system' });
    }

    const transcription = diarizeResult.data as TranscriptionResult;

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
        `Transcription complete (${transcription.speaker_count || 1} speakers)`
      );
      console.log(`[TranscribeAudio] Live stream ended: ${streamId}`);
    }

    const duration = transcription.duration ? `${transcription.duration.toFixed(1)}s` : 'unknown';
    const speakerInfo = transcription.speaker_count
      ? ` (${transcription.speaker_count} speakers detected)`
      : '';

    const formattedTranscript = this.formatTranscriptWithSpeakers(transcription);

    const message = [
      `**Transcription Complete**${speakerInfo}`,
      '',
      `- Language: ${transcription.language || 'auto-detected'}`,
      `- Duration: ${duration}`,
      `- Segments: ${transcription.segments?.length || 0}`,
      '',
      '**Text:**',
      '',
      formattedTranscript || '(No speech detected)',
    ].join('\n');

    return this.createSuccessResult(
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
      },
      'system',
      message
    );
  }
}
