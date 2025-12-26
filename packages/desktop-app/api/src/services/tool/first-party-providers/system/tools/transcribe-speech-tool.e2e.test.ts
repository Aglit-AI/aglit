/**
 * E2E Test for TranscribeSpeechTool
 *
 * This test uses Piper TTS to generate audio, then transcribes it using
 * the p1_system_transcribe_speech tool.
 *
 * Prerequisites:
 *   - Piper TTS environment: node scripts/setup-python-deps.js --env piper-tts
 *   - Whisper environment: node scripts/setup-python-deps.js --env whisper
 *   - For diarization: node scripts/setup-python-deps.js --env whisper-diarize-local
 *   - ffmpeg installed (for multi-speaker tests)
 *
 * Run with:
 *   pnpm exec jest transcribe-speech-tool.e2e.test.ts --testTimeout=180000
 */

import { spawnSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { speak, AVAILABLE_VOICES } from './piper-bridge';
import { TestHarness } from '../../../../../testing/tool-test-harness';

function getUserDataPath(): string {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/') ? path.join(os.homedir(), override.slice(2)) : override;
  }
  return path.join(os.homedir(), '.aglit-ai');
}

function isWhisperAvailable(): boolean {
  const pythonPath = path.join(getUserDataPath(), 'python-venvs', 'whisper', 'bin', 'python3');
  if (!fs.existsSync(pythonPath)) {
    return false;
  }

  const checkResult = spawnSync(pythonPath, ['-c', 'from faster_whisper import WhisperModel'], {
    encoding: 'utf8',
    timeout: 10000,
  });

  return checkResult.status === 0;
}

function isWhisperDiarizeAvailable(): boolean {
  const pythonPath = path.join(
    getUserDataPath(),
    'python-venvs',
    'whisper-diarize-local',
    'bin',
    'python3'
  );
  if (!fs.existsSync(pythonPath)) {
    return false;
  }

  const checkResult = spawnSync(
    pythonPath,
    [
      '-c',
      'from faster_whisper import WhisperModel; from resemblyzer import VoiceEncoder; import librosa',
    ],
    { encoding: 'utf8', timeout: 10000 }
  );

  return checkResult.status === 0;
}

function isFFmpegAvailable(): boolean {
  try {
    const result = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

async function concatenateWavFiles(inputFiles: string[], outputPath: string): Promise<void> {
  const listPath = path.join(os.tmpdir(), `concat-list-${Date.now()}.txt`);
  const listContent = inputFiles.map(f => `file '${f}'`).join('\n');
  fs.writeFileSync(listPath, listContent);

  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-c',
      'copy',
      outputPath,
    ]);

    let stderr = '';
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });

    proc.on('close', code => {
      try {
        fs.unlinkSync(listPath);
      } catch {
        // ignore
      }

      if (code !== 0) {
        reject(new Error(`ffmpeg failed: ${stderr}`));
      } else {
        resolve();
      }
    });

    proc.on('error', error => {
      try {
        fs.unlinkSync(listPath);
      } catch {
        // ignore
      }
      reject(error);
    });
  });
}

describe('TranscribeSpeechTool E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  const tempFiles: string[] = [];

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  });

  afterAll(async () => {
    // Clean up temp files
    for (const file of tempFiles) {
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
        }
      } catch {
        // ignore cleanup errors
      }
    }
    await harness.cleanup();
  });

  describe('Prerequisites', () => {
    it('should have Piper TTS voices available', () => {
      expect(AVAILABLE_VOICES['en-US-male']).toBeDefined();
    });
  });

  describe('Basic transcription', () => {
    const whisperAvailable = isWhisperAvailable() || isWhisperDiarizeAvailable();

    (whisperAvailable ? describe : describe.skip)('With Whisper installed', () => {
      it('should transcribe a simple audio file', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        // Step 1: Generate audio with Piper TTS
        const text = 'Hello world. This is a test of the speech transcription system.';
        const outputPath = path.join(os.tmpdir(), `transcribe-test-${Date.now()}.wav`);
        tempFiles.push(outputPath);

        const speakResult = await speak({
          text,
          voice: 'en-US-male',
          outputPath,
        });

        expect(speakResult.error).toBeUndefined();
        expect(fs.existsSync(speakResult.outputPath)).toBe(true);

        // Step 2: Transcribe using the tool
        const result = await harness.executeTool(
          'p1_system_transcribe_speech',
          {
            audio_path: speakResult.outputPath,
            model: 'base',
          },
          'root-agent',
          { timeout: 120000 }
        );

        expect(result.success).toBe(true);
        expect(result.error).toBeUndefined();

        // Parse the result
        const meta = result.rawResult?._meta?.result ?? result.rawResult;
        expect(meta?.success).toBe(true);
        expect(meta?.text).toBeDefined();
        expect(typeof meta?.text).toBe('string');
        expect(meta?.text.length).toBeGreaterThan(0);

        // Check that the transcription contains expected words
        const transcribedText = meta?.text?.toLowerCase() ?? '';
        expect(transcribedText).toContain('hello');
        expect(transcribedText).toContain('world');

        console.log('\n--- Transcription Result ---');
        console.log(`Language: ${meta?.language}`);
        console.log(`Duration: ${meta?.duration}s`);
        console.log(`Text: ${meta?.text}`);
      }, 120000);

      it('should detect language automatically', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        // Generate English audio
        const outputPath = path.join(os.tmpdir(), `transcribe-lang-test-${Date.now()}.wav`);
        tempFiles.push(outputPath);

        const speakResult = await speak({
          text: 'The quick brown fox jumps over the lazy dog.',
          voice: 'en-US-female',
          outputPath,
        });

        expect(speakResult.error).toBeUndefined();

        const result = await harness.executeTool(
          'p1_system_transcribe_speech',
          {
            audio_path: speakResult.outputPath,
            model: 'base',
          },
          'root-agent',
          { timeout: 120000 }
        );

        expect(result.success).toBe(true);

        const meta = result.rawResult?._meta?.result ?? result.rawResult;
        expect(meta?.language).toBe('en');
      }, 120000);

      it('should return segments with timestamps', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        const outputPath = path.join(os.tmpdir(), `transcribe-segments-test-${Date.now()}.wav`);
        tempFiles.push(outputPath);

        const speakResult = await speak({
          text: 'First sentence here. Second sentence follows. Third sentence at the end.',
          voice: 'en-US-male',
          outputPath,
        });

        expect(speakResult.error).toBeUndefined();

        const result = await harness.executeTool(
          'p1_system_transcribe_speech',
          {
            audio_path: speakResult.outputPath,
            model: 'base',
          },
          'root-agent',
          { timeout: 120000 }
        );

        expect(result.success).toBe(true);

        const meta = result.rawResult?._meta?.result ?? result.rawResult;
        expect(meta?.segments).toBeDefined();
        expect(Array.isArray(meta?.segments)).toBe(true);
        expect(meta?.segments.length).toBeGreaterThan(0);

        // Each segment should have start, end, and text
        for (const segment of meta?.segments ?? []) {
          expect(typeof segment.start).toBe('number');
          expect(typeof segment.end).toBe('number');
          expect(typeof segment.text).toBe('string');
          expect(segment.end).toBeGreaterThanOrEqual(segment.start);
        }
      }, 120000);

      it('should handle non-existent file gracefully', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        const result = await harness.executeTool(
          'p1_system_transcribe_speech',
          {
            audio_path: '/nonexistent/path/to/audio.wav',
            model: 'base',
          },
          'root-agent',
          { timeout: 30000 }
        );

        expect(result.success).toBe(false);
        expect(result.error).toBeDefined();
        expect(result.error?.toLowerCase()).toContain('not found');
      }, 30000);
    });

    (!whisperAvailable ? describe : describe.skip)('Whisper not available', () => {
      it('should skip tests when whisper is not installed', () => {
        console.log('\n--- Whisper Not Available ---');
        console.log('To enable transcription tests, run:');
        console.log('  node scripts/setup-python-deps.js --env whisper');
        console.log('Or for diarization support:');
        console.log('  node scripts/setup-python-deps.js --env whisper-diarize-local');
        expect(true).toBe(true);
      });
    });
  });

  describe('Speaker diarization', () => {
    const diarizeAvailable = isWhisperDiarizeAvailable();
    const ffmpegAvailable = isFFmpegAvailable();

    (diarizeAvailable && ffmpegAvailable ? describe : describe.skip)(
      'With diarization support',
      () => {
        it('should detect multiple speakers', async () => {
          if (!serverAvailable) {
            throw new Error('Server not available. Start with "pnpm run dev".');
          }

          // Generate audio with 2 different voices
          const audioFiles: string[] = [];

          const maleOutput = path.join(os.tmpdir(), `transcribe-diarize-male-${Date.now()}.wav`);
          tempFiles.push(maleOutput);
          const maleResult = await speak({
            text: 'Good morning. How are you doing today?',
            voice: 'en-US-male',
            outputPath: maleOutput,
          });
          expect(maleResult.error).toBeUndefined();
          audioFiles.push(maleResult.outputPath);

          const femaleOutput = path.join(
            os.tmpdir(),
            `transcribe-diarize-female-${Date.now()}.wav`
          );
          tempFiles.push(femaleOutput);
          const femaleResult = await speak({
            text: 'I am doing great, thank you for asking!',
            voice: 'en-US-female',
            outputPath: femaleOutput,
          });
          expect(femaleResult.error).toBeUndefined();
          audioFiles.push(femaleResult.outputPath);

          // Concatenate
          const combinedPath = path.join(
            os.tmpdir(),
            `transcribe-diarize-combined-${Date.now()}.wav`
          );
          tempFiles.push(combinedPath);
          await concatenateWavFiles(audioFiles, combinedPath);

          // Transcribe with diarization
          const result = await harness.executeTool(
            'p1_system_transcribe_speech',
            {
              audio_path: combinedPath,
              model: 'base',
              diarize: true,
              num_speakers: 2,
            },
            'root-agent',
            { timeout: 180000 }
          );

          expect(result.success).toBe(true);

          const meta = result.rawResult?._meta?.result ?? result.rawResult;
          expect(meta?.speaker_count).toBe(2);
          expect(meta?.speakers).toHaveLength(2);

          // Verify segments have speaker labels
          for (const segment of meta?.segments ?? []) {
            expect(segment.speaker).toBeDefined();
            expect(segment.speaker).toMatch(/^SPEAKER_\d{2}$/);
          }

          console.log('\n--- Diarization Result ---');
          console.log(`Speakers: ${meta?.speaker_count}`);
          console.log(`Speaker IDs: ${meta?.speakers?.join(', ')}`);
          console.log(`Text: ${meta?.text}`);
        }, 180000);
      }
    );

    (!diarizeAvailable ? describe : describe.skip)('Diarization not available', () => {
      it('should skip diarization tests when whisper-diarize-local is not installed', () => {
        console.log('\n--- Whisper Diarize Local Not Available ---');
        console.log('To enable speaker diarization tests, run:');
        console.log('  node scripts/setup-python-deps.js --env whisper-diarize-local');
        expect(true).toBe(true);
      });
    });

    (!ffmpegAvailable ? describe : describe.skip)('FFmpeg not available', () => {
      it('should skip tests when ffmpeg is not installed', () => {
        console.log('\n--- FFmpeg Not Available ---');
        console.log('FFmpeg is required for multi-speaker audio tests.');
        console.log('Install with: brew install ffmpeg');
        expect(true).toBe(true);
      });
    });
  });
});
