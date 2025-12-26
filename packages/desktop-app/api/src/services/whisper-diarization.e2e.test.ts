/**
 * E2E Test for Speaker Diarization
 *
 * This test uses Piper TTS to generate audio with 2 different voices,
 * then runs whisper diarization to identify and split speakers.
 *
 * Prerequisites:
 *   - Piper TTS environment: node scripts/setup-python-deps.js --env piper-tts
 *   - Whisper diarization environment: node scripts/setup-python-deps.js --env whisper-diarize-local
 *   - ffmpeg installed for audio concatenation
 *
 * Run with:
 *   pnpm exec jest whisper-diarization.e2e.test.ts --testTimeout=180000
 */

import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Import piper-bridge functions
import { speak, AVAILABLE_VOICES } from './tool/first-party-providers/system/tools/piper-bridge';

interface DiarizationResult {
  text: string;
  language: string;
  speakers: string[];
  speaker_count: number;
  segments: Array<{
    start: number;
    end: number;
    text: string;
    speaker: string;
  }>;
  diarization_backend?: string;
  error?: string;
}

function getWhisperDiarizePython(): string {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.startsWith('~/')
    ? path.join(os.homedir(), process.env.AGLIT_USER_DATA_PATH.slice(2))
    : process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai');

  return path.join(userDataPath, 'python-venvs', 'whisper-diarize-local', 'bin', 'python3');
}

function getWhisperScript(): string {
  // Try multiple paths for the whisper script
  const candidates = [
    path.resolve(__dirname, '../../scripts/whisper_transcribe.py'),
    path.resolve(__dirname, '../../../scripts/whisper_transcribe.py'),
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

function isPiperAvailable(): boolean {
  try {
    const piperCheck = spawnSync('piper', ['--version'], { encoding: 'utf8', timeout: 5000 });
    return piperCheck.status === 0;
  } catch {
    return false;
  }
}

function isWhisperDiarizeAvailable(): boolean {
  const pythonPath = getWhisperDiarizePython();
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

async function transcribeWithDiarization(
  audioPath: string,
  numSpeakers?: number
): Promise<DiarizationResult> {
  const pythonPath = getWhisperDiarizePython();
  const scriptPath = getWhisperScript();

  const args = [scriptPath, audioPath, '--diarize-local'];
  if (numSpeakers !== undefined) {
    args.push('--num-speakers', String(numSpeakers));
  }

  return new Promise((resolve, reject) => {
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
        reject(new Error(`Whisper failed (code ${code}): ${stderr}`));
        return;
      }

      try {
        const result = JSON.parse(stdout.trim()) as DiarizationResult;
        if (result.error) {
          reject(new Error(result.error));
        } else {
          resolve(result);
        }
      } catch (parseError) {
        reject(new Error(`Failed to parse whisper output: ${stdout}`));
      }
    });

    proc.on('error', reject);
  });
}

describe('Speaker Diarization E2E', () => {
  const tempFiles: string[] = [];

  afterAll(() => {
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
  });

  describe('Prerequisites', () => {
    it('should have Piper TTS voices available', () => {
      expect(AVAILABLE_VOICES['en-US-male']).toBeDefined();
      expect(AVAILABLE_VOICES['en-US-female']).toBeDefined();
    });

    it('should have ffmpeg installed', () => {
      expect(isFFmpegAvailable()).toBe(true);
    });
  });

  describe('Speaker diarization with local model', () => {
    // Skip tests if prerequisites aren't met
    const whisperAvailable = isWhisperDiarizeAvailable();
    const ffmpegAvailable = isFFmpegAvailable();

    (whisperAvailable && ffmpegAvailable ? describe : describe.skip)(
      'Full diarization flow',
      () => {
        it('should detect 2 speakers from audio with male and female voices', async () => {
          // Step 1: Generate audio with 2 different voices
          const dialogue = [
            { voice: 'en-US-male', text: 'Hello! My name is John. How are you doing today?' },
            {
              voice: 'en-US-female',
              text: 'Hi John! I am Sarah. I am doing great, thank you for asking.',
            },
            {
              voice: 'en-US-male',
              text: 'That is wonderful to hear. What are your plans for the weekend?',
            },
            {
              voice: 'en-US-female',
              text: 'I am planning to go hiking in the mountains. Would you like to join me?',
            },
            { voice: 'en-US-male', text: 'That sounds amazing! I would love to come along.' },
          ];

          const audioFiles: string[] = [];

          for (let i = 0; i < dialogue.length; i++) {
            const { voice, text } = dialogue[i];
            const outputPath = path.join(os.tmpdir(), `diarize-test-${i}-${Date.now()}.wav`);
            tempFiles.push(outputPath);

            const result = await speak({
              text,
              voice,
              outputPath,
            });

            expect(result.error).toBeUndefined();
            expect(result.outputPath).toBeTruthy();
            expect(fs.existsSync(result.outputPath)).toBe(true);

            audioFiles.push(result.outputPath);
          }

          // Step 2: Concatenate audio files
          const combinedPath = path.join(os.tmpdir(), `diarize-combined-${Date.now()}.wav`);
          tempFiles.push(combinedPath);

          await concatenateWavFiles(audioFiles, combinedPath);
          expect(fs.existsSync(combinedPath)).toBe(true);

          // Step 3: Run diarization with hint that there are 2 speakers
          const result = await transcribeWithDiarization(combinedPath, 2);

          // Step 4: Verify results
          expect(result.error).toBeUndefined();
          expect(result.speaker_count).toBe(2);
          expect(result.speakers).toHaveLength(2);
          expect(result.segments).toBeDefined();
          expect(result.segments.length).toBeGreaterThan(0);

          // Each segment should have a speaker label
          for (const segment of result.segments) {
            expect(segment.speaker).toBeDefined();
            expect(segment.speaker).toMatch(/^SPEAKER_\d{2}$/);
          }

          // Log results for debugging
          console.log('\n--- Diarization Results ---');
          console.log(`Speakers detected: ${result.speaker_count}`);
          console.log(`Speaker IDs: ${result.speakers.join(', ')}`);
          console.log(`Backend: ${result.diarization_backend || 'unknown'}`);
          console.log('\nTranscription with speaker labels:');
          console.log(result.text);
        }, 180000); // 3 minute timeout for model loading + processing

        it('should correctly assign speaker labels to segments', async () => {
          // Simpler test with just 2 utterances
          const audioFiles: string[] = [];

          // Male voice
          const maleOutput = path.join(os.tmpdir(), `diarize-male-${Date.now()}.wav`);
          tempFiles.push(maleOutput);
          const maleResult = await speak({
            text: 'Good morning everyone. Welcome to the meeting.',
            voice: 'en-US-male',
            outputPath: maleOutput,
          });
          expect(maleResult.error).toBeUndefined();
          audioFiles.push(maleResult.outputPath);

          // Female voice
          const femaleOutput = path.join(os.tmpdir(), `diarize-female-${Date.now()}.wav`);
          tempFiles.push(femaleOutput);
          const femaleResult = await speak({
            text: 'Thank you for having me. I am excited to be here.',
            voice: 'en-US-female',
            outputPath: femaleOutput,
          });
          expect(femaleResult.error).toBeUndefined();
          audioFiles.push(femaleResult.outputPath);

          // Concatenate
          const combinedPath = path.join(os.tmpdir(), `diarize-simple-${Date.now()}.wav`);
          tempFiles.push(combinedPath);
          await concatenateWavFiles(audioFiles, combinedPath);

          // Transcribe with diarization (hint: 2 speakers)
          const result = await transcribeWithDiarization(combinedPath, 2);

          expect(result.speaker_count).toBe(2);

          // Verify we have segments from both speakers
          const speakersInSegments = new Set(result.segments.map(s => s.speaker));
          expect(speakersInSegments.size).toBe(2);
        }, 120000);
      }
    );

    (!whisperAvailable ? describe : describe.skip)('Whisper diarize not available', () => {
      it('should skip tests when whisper-diarize-local is not installed', () => {
        console.log('\n--- Whisper Diarize Local Not Available ---');
        console.log('To enable speaker diarization tests, run:');
        console.log('  node scripts/setup-python-deps.js --env whisper-diarize-local');
        expect(true).toBe(true);
      });
    });

    (!ffmpegAvailable ? describe : describe.skip)('FFmpeg not available', () => {
      it('should skip tests when ffmpeg is not installed', () => {
        console.log('\n--- FFmpeg Not Available ---');
        console.log('FFmpeg is required for audio concatenation.');
        console.log('Install with: brew install ffmpeg');
        expect(true).toBe(true);
      });
    });
  });
});
