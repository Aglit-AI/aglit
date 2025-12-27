import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../utils/path-manager';

const SCRIPT_PATH = process.env.WHISPER_SCRIPT || resolveScriptPath();
function getVenvDir(): string {
  return path.join(PathManager.getUserDataPath(), 'python-venvs', 'whisper');
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

let setupPromise: Promise<void> | null = null;

function resolveWhisperInstaller(): string | null {
  const dir = __dirname;
  const candidates = [
    // Runtime/dist paths (for built/packaged application)
    path.resolve(dir, '../../scripts/install-whisper.js'),
    path.resolve(dir, '../../../scripts/install-whisper.js'),
    path.resolve(dir, '../../../../scripts/install-whisper.js'),
    path.resolve(dir, '../scripts/install-whisper.js'),
    // Development paths
    path.resolve(process.cwd(), 'scripts/install-whisper.js'),
    path.resolve(process.cwd(), '../../../scripts/install-whisper.js'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function resolveScriptPath(): string {
  if (process.env.WHISPER_SCRIPT) {
    return process.env.WHISPER_SCRIPT;
  }

  const dir = __dirname;
  const candidates = [
    // Runtime/dist paths (for built/packaged application)
    path.resolve(dir, '../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../scripts/whisper_transcribe.py'),
    // Development paths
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

async function ensurePythonEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready
  if (fs.existsSync(getVenvPython())) {
    const checkResult = spawnSync(
      getVenvPython(),
      ['-c', 'from faster_whisper import WhisperModel'],
      {
        encoding: 'utf8',
        timeout: 5000,
      }
    );

    if (checkResult.status === 0) {
      return; // Environment is ready
    }
  }

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Whisper environment...');

      // Try to use the installer script if available
      const installerPath = resolveWhisperInstaller();
      if (installerPath) {
        console.log('📦 Using Whisper installer script...');
        const installResult = spawnSync('node', [installerPath], {
          encoding: 'utf8',
          timeout: 600000, // 10 minutes for full installation
          stdio: 'inherit', // Show output in real-time
        });

        if (installResult.status === 0) {
          console.log('✅ Whisper installed successfully via installer script');
          return;
        } else {
          console.warn('⚠️ Installer script failed, falling back to manual installation');
        }
      } else {
        console.log('⚠️ Installer script not found, using manual installation');
      }

      // Fallback to manual installation (original logic)
      await manualWhisperInstallation();
    } catch (error) {
      setupPromise = null; // Reset so it can be retried
      throw error;
    }
  })();

  return setupPromise;
}

async function manualWhisperInstallation(): Promise<void> {
  console.log('🔧 Manual Whisper installation...');

  // Find system Python
  const systemPython = process.env.PYTHON3 || 'python3';

  // Verify Python is available
  const pythonCheck = spawnSync(systemPython, ['--version'], { encoding: 'utf8' });
  if (pythonCheck.status !== 0) {
    throw new Error(`Python not found. Please install Python 3.8+ (tried: ${systemPython})`);
  }

  // Create venv directory
  fs.mkdirSync(getVenvDir(), { recursive: true });

  // Create virtual environment
  console.log('📦 Creating virtual environment...');
  const venvResult = spawnSync(systemPython, ['-m', 'venv', getVenvDir()], {
    encoding: 'utf8',
    timeout: 30000,
  });

  if (venvResult.status !== 0) {
    throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
  }

  // Install faster-whisper (4-8x faster than openai-whisper)
  console.log('📥 Installing faster-whisper (this may take a few minutes)...');
  const installResult = spawnSync(
    getVenvPython(),
    ['-m', 'pip', 'install', '--quiet', 'faster-whisper'],
    {
      encoding: 'utf8',
      timeout: 300000, // 5 minutes for installation
    }
  );

  if (installResult.status !== 0) {
    throw new Error(`Failed to install faster-whisper: ${installResult.stderr}`);
  }

  // Verify installation
  const verifyResult = spawnSync(
    getVenvPython(),
    ['-c', 'from faster_whisper import WhisperModel; print("ok")'],
    {
      encoding: 'utf8',
      timeout: 5000,
    }
  );

  if (verifyResult.status !== 0) {
    throw new Error(`Failed to verify faster-whisper installation: ${verifyResult.stderr}`);
  }

  console.log('✅ Faster-Whisper Python environment ready');
}

interface WhisperInvocationOptions {
  args: string[];
  cwd?: string;
}

interface WhisperInvocationResult<T> {
  data?: T;
  error?: string;
}

async function runPythonScript<T>(
  options: WhisperInvocationOptions
): Promise<WhisperInvocationResult<T>> {
  // Ensure Python environment is set up before running
  try {
    await ensurePythonEnvironment();
  } catch (error: any) {
    return { error: `Failed to set up Python environment: ${error.message}` };
  }

  return new Promise(resolve => {
    if (!fsExists(SCRIPT_PATH)) {
      resolve({ error: `Whisper helper script not found at ${SCRIPT_PATH}` });
      return;
    }

    const python = spawn(getVenvPython(), [SCRIPT_PATH, ...options.args], {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    let killed = false;

    // Timeout after 30 seconds to prevent hanging
    const timeout = setTimeout(() => {
      if (!killed) {
        killed = true;
        python.kill('SIGTERM');
        console.warn('⚠️ [WhisperBridge] Python process timed out after 30s');
        resolve({ error: 'Transcription timed out' });
      }
    }, 30000);

    python.stdout.setEncoding('utf8');
    python.stdout.on('data', chunk => {
      stdout += chunk;
    });

    python.stderr.setEncoding('utf8');
    python.stderr.on('data', chunk => {
      stderr += chunk;
    });

    python.on('close', code => {
      // Only treat stderr as warning/error if exit code is non-zero
      // Whisper writes download progress to stderr, which is normal
      if (code !== 0 && code !== null) {
        console.warn(`⚠️ [WhisperBridge] Python exited with code ${code}`);
        if (stderr.trim().length > 0) {
          console.warn('⚠️ [WhisperBridge] Python stderr:', stderr.trim());
        }
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: message });
        return;
      }

      // Success case - ignore stderr (it's likely just progress output)
      if (stderr.trim().length > 0 && !stderr.includes('%|')) {
        // Only log stderr if it doesn't look like progress output
        console.log('ℹ️ [WhisperBridge] Python info:', stderr.trim());
      }

      const trimmed = stdout.trim();
      if (!trimmed) {
        resolve({ error: 'Python helper returned no data' });
        return;
      }

      try {
        const parsed = JSON.parse(trimmed) as T;
        if ((parsed as any)?.error) {
          const errorMessage = String((parsed as any).error);
          console.warn('⚠️ [WhisperBridge] Python error:', errorMessage);
          resolve({ error: errorMessage });
          return;
        }
        resolve({ data: parsed });
      } catch (error) {
        console.error('❌ [WhisperBridge] Failed to parse Python output:', error);
        resolve({ error: 'Failed to parse Whisper helper output' });
      }
    });

    python.on('error', error => {
      console.error('❌ [WhisperBridge] Failed to start Python process:', error);
      resolve({ error: String(error) });
    });
  });
}

function fsExists(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

export interface WhisperTranscriptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface WhisperTranscriptionResult {
  text: string;
  language?: string;
  segments: WhisperTranscriptionSegment[];
}

export interface TranscribeOptions {
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo';
  language?: string;
  /** Enable speaker diarization (identifies different speakers) */
  diarize?: boolean;
  /** Number of speakers (if known) - helps clustering accuracy */
  numSpeakers?: number;
}

export interface WhisperSpeakerSegment {
  start: number;
  end: number;
  text: string;
  speaker: string; // e.g., "SPEAKER_00"
}

export interface WhisperDiarizedResult {
  text: string; // Full text with [SPEAKER_XX]: prefixes
  language?: string;
  speakers: string[]; // List of unique speakers
  speaker_count: number;
  segments: WhisperSpeakerSegment[];
  diarization_backend?: string;
}

/**
 * Transcribe audio file to text using Whisper
 *
 * @param audioPath - Path to audio file (supports mp3, wav, webm, flac, etc.)
 * @param options - Transcription options
 * @returns Transcription result with text, language, and segments
 */
export async function transcribeAudio(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperTranscriptionResult>> {
  console.log(
    `🎤 [WhisperBridge] transcribeAudio called with path: ${audioPath}, options:`,
    options
  );

  const args = [audioPath];

  if (options.model) {
    args.push('--model', options.model);
  }

  if (options.language) {
    args.push('--language', options.language);
  }

  const result = await runPythonScript<WhisperTranscriptionResult>({ args });
  console.log(`🎤 [WhisperBridge] transcribeAudio result:`, JSON.stringify(result));
  return result;
}

/**
 * Transcribe audio with speaker diarization (identifies who said what)
 *
 * @param audioPath - Path to audio file
 * @param options - Transcription options including diarization settings
 * @returns Diarized result with speaker-labeled segments
 */
export async function transcribeAudioWithDiarization(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperDiarizedResult>> {
  const args = [audioPath, '--diarize-local']; // Use local diarization (no API needed)

  if (options.model) {
    args.push('--model', options.model);
  }

  if (options.language) {
    args.push('--language', options.language);
  }

  if (options.numSpeakers) {
    args.push('--num-speakers', String(options.numSpeakers));
  }

  return runPythonScript<WhisperDiarizedResult>({ args });
}

/**
 * Check if Whisper is available
 */
export async function isWhisperAvailable(): Promise<boolean> {
  try {
    await ensurePythonEnvironment();
    return true;
  } catch {
    return false;
  }
}
