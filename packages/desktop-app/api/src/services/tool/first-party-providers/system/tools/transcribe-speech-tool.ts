import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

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

function getWhisperVenvDir(diarize: boolean): string {
  const envName = diarize ? 'whisper-diarize-local' : 'whisper';
  return path.join(PathManager.getUserDataPath(), 'python-venvs', envName);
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

/**
 * Speech-to-text transcription tool using Whisper
 */
export class TranscribeSpeechTool extends BaseTool {
  get id(): string {
    return 'p1_system_transcribe_speech';
  }

  get name(): string {
    return 'p1_system_transcribe_speech';
  }

  get description(): string {
    return 'Transcribe audio files to text using Whisper. Supports 99 languages with automatic language detection. Options include model size selection and speaker diarization for multi-speaker audio.';
  }

  get shortDescription(): string {
    return 'Transcribe audio files to text with speaker diarization';
  }

  get categories(): string[] {
    return ['System', 'Audio'];
  }

  get providerId(): string {
    return 'system';
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const {
        audio_path,
        model = 'base',
        language,
        diarize = false,
        num_speakers,
        word_timestamps = false,
      } = args;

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

      // Run transcription
      const result = await this.runTranscription(pythonPath, cmdArgs);

      if (result.error) {
        return this.createErrorResult(result.error, { windowId: 'system' });
      }

      // Build success message
      const duration = result.duration ? `${result.duration.toFixed(1)}s` : 'unknown';
      const speakerInfo = result.speaker_count
        ? ` (${result.speaker_count} speakers detected)`
        : '';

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
        },
        'system',
        message
      );
    } catch (error: any) {
      console.error('[TranscribeSpeechTool] Error:', error);
      return this.createErrorResult(error.message || 'Transcription failed', {
        windowId: 'system',
      });
    }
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
