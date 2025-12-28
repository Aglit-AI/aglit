import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../../../../../utils/path-manager';

function getVenvDir(): string {
  return path.join(PathManager.getUserDataPath(), 'python-venvs', 'piper-tts');
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}
function getModelDir(): string {
  return path.join(getVenvDir(), 'models');
}

// Voice models available: https://huggingface.co/rhasspy/piper-voices
export const AVAILABLE_VOICES: Record<string, string> = {
  'en-US-male': 'en_US-lessac-medium',
  'en-US-female': 'en_US-amy-medium',
  'en-GB-male': 'en_GB-alan-low',
  'en-GB-female': 'en_GB-alba-medium',
  'es-ES-male': 'es_ES-davefx-medium',
  'es-ES-female': 'es_ES-carlfm-x_low',
  'fr-FR-male': 'fr_FR-siwis-medium',
  'fr-FR-female': 'fr_FR-upmc-medium',
  'de-DE-male': 'de_DE-thorsten-medium',
  'de-DE-female': 'de_DE-eva_k-x_low',
};

const DEFAULT_VOICE = 'en-US-male';

let setupPromise: Promise<void> | null = null;
let pythonEnsurePromise: Promise<boolean> | null = null;
let backgroundWarmupScheduled = false;

interface PythonCommand {
  executable: string;
  prefixArgs: string[];
}

function resolvePythonInstallerPath(): string | null {
  const candidates: string[] = [];

  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'scripts/install-python.js'));
    candidates.push(path.join(appPath, '../scripts/install-python.js'));
  } catch (error) {
    // ignore
  }

  candidates.push(path.resolve(__dirname, '../../../../../../../../scripts/install-python.js'));
  candidates.push(path.join(process.cwd(), 'scripts/install-python.js'));

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (error) {
      // ignore and try next
    }
  }

  return null;
}

async function ensurePythonAvailable(): Promise<boolean> {
  if (pythonEnsurePromise) {
    return pythonEnsurePromise;
  }

  pythonEnsurePromise = (async () => {
    try {
      const installerPath = resolvePythonInstallerPath();
      if (!installerPath) {
        console.warn('⚠️ [PiperBridge] Python installer script not found; continuing without auto-install.');
        return false;
      }

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const installerModule = require(installerPath) as { ensurePython?: (options?: Record<string, unknown>) => Promise<boolean> };
      if (typeof installerModule.ensurePython !== 'function') {
        console.warn('⚠️ [PiperBridge] Python installer module missing ensurePython export.');
        return false;
      }

      const success = await installerModule.ensurePython({ logPrefix: '[PythonInstaller:Piper]' });
      if (!success) {
        console.warn('⚠️ [PiperBridge] Python installer reported failure; Python may still be unavailable.');
      }
      return success;
    } catch (error) {
      console.warn('⚠️ [PiperBridge] Failed to ensure Python dependency:', error instanceof Error ? error.message : error);
      return false;
    }
  })();

  try {
    return await pythonEnsurePromise;
  } finally {
    pythonEnsurePromise = null;
  }
}

async function findPythonCommand(): Promise<PythonCommand | null> {
  const candidates: PythonCommand[] = [];

  if (process.env.PYTHON3) {
    candidates.push({ executable: process.env.PYTHON3, prefixArgs: [] });
  }

  candidates.push({ executable: 'python3', prefixArgs: [] });
  candidates.push({ executable: 'python', prefixArgs: [] });

  if (process.platform === 'win32') {
    candidates.push({ executable: 'py', prefixArgs: ['-3'] });
  }

  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`)) {
      continue;
    }
    seen.add(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`);

    const result = await runCommand(candidate.executable, [...candidate.prefixArgs, '--version'], 15000);
    if (result.success) {
      return candidate;
    }
  }

  return null;
}

async function ensurePiperEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready
  if (fs.existsSync(getVenvPython())) {
    const checkResult = await runCommand(getVenvPython(), ['-c', 'import piper']);
    if (checkResult.success) {
      return; // Environment is ready
    }
  }

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Piper TTS environment...');

      let pythonCommand = await findPythonCommand();
      if (!pythonCommand) {
        await ensurePythonAvailable();
        pythonCommand = await findPythonCommand();
      }

      if (!pythonCommand) {
        throw new Error('Python not found. Please install Python 3.8+ or enable automatic installation.');
      }

      // Create venv directory
      fs.mkdirSync(getVenvDir(), { recursive: true });

      // Create virtual environment
      console.log('📦 Creating virtual environment...');
      const venvResult = await runCommand(
        pythonCommand.executable,
        [...pythonCommand.prefixArgs, '-m', 'venv', getVenvDir()],
        120000
      );
      if (!venvResult.success) {
        throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
      }

      // Install piper-tts
      console.log('📥 Installing piper-tts (this may take a minute)...');
      const installResult = await runCommand(
        getVenvPython(),
        ['-m', 'pip', 'install', '--quiet', 'piper-tts'],
        180000
      );

      if (!installResult.success) {
        throw new Error(`Failed to install piper-tts: ${installResult.stderr}`);
      }

      // Verify installation
      const verifyResult = await runCommand(getVenvPython(), ['-c', 'import piper']);
      if (!verifyResult.success) {
        throw new Error(`Failed to verify piper installation: ${verifyResult.stderr}`);
      }

      // Download default voice model
      const defaultModelName = AVAILABLE_VOICES[DEFAULT_VOICE];
      await downloadVoiceModel(defaultModelName);

      console.log('✅ Piper TTS environment ready');
    } catch (error) {
      setupPromise = null; // Reset so it can be retried
      throw error;
    }
  })();

  return setupPromise;
}

async function downloadVoiceModel(modelName: string): Promise<void> {
  fs.mkdirSync(getModelDir(), { recursive: true });

  const modelPath = path.join(getModelDir(), `${modelName}.onnx`);
  const configPath = path.join(getModelDir(), `${modelName}.onnx.json`);

  // Skip if already downloaded
  if (fs.existsSync(modelPath) && fs.existsSync(configPath)) {
    return;
  }

  console.log(`📥 Downloading ${modelName} voice model...`);

  // Parse model name to build URL (e.g., en_US-lessac-medium -> en/en_US/lessac/medium/)
  const parts = modelName.split('-');
  if (parts.length < 2) {
    throw new Error(`Invalid model name format: ${modelName}`);
  }

  const [langCode, voiceName, quality = 'medium'] = parts;
  const [lang] = langCode.split('_');

  const baseUrl = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';
  const modelUrl = `${baseUrl}/${lang}/${langCode}/${voiceName}/${quality}/${modelName}.onnx`;
  const configUrl = `${baseUrl}/${lang}/${langCode}/${voiceName}/${quality}/${modelName}.onnx.json`;

  // Download model
  if (!fs.existsSync(modelPath)) {
    const modelDownload = await runCommand('curl', ['-L', '-o', modelPath, modelUrl]);
    if (!modelDownload.success) {
      throw new Error(`Failed to download voice model from ${modelUrl}`);
    }
  }

  // Download config
  if (!fs.existsSync(configPath)) {
    const configDownload = await runCommand('curl', ['-L', '-o', configPath, configUrl]);
    if (!configDownload.success) {
      throw new Error('Failed to download voice config');
    }
  }
}

interface RunCommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise((resolve) => {
    const proc = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const timeout = setTimeout(() => {
      proc.kill();
      resolve({ success: false, stdout, stderr: 'Command timed out' });
    }, timeoutMs);

    proc.on('close', (code) => {
      clearTimeout(timeout);
      resolve({
        success: code === 0,
        stdout,
        stderr
      });
    });

    proc.on('error', (error) => {
      clearTimeout(timeout);
      resolve({
        success: false,
        stdout,
        stderr: error.message
      });
    });
  });
}

export interface SpeakOptions {
  text: string;
  outputPath?: string;
  voice?: string; // e.g., 'en-US-male', 'fr-FR-female'
  speed?: number;
}

type WavInfo = {
  dataOffset: number;
  dataSize: number;
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
};

function parseWavInfo(buffer: Buffer): WavInfo | null {
  if (buffer.length < 44) {
    return null;
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') {
    return null;
  }
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let sampleRate = 0;
  let numChannels = 0;
  let bitsPerSample = 0;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataOffset = offset + 8;

    if (chunkId === 'fmt ') {
      const audioFormat = buffer.readUInt16LE(chunkDataOffset);
      if (audioFormat !== 1) {
        return null;
      }
      numChannels = buffer.readUInt16LE(chunkDataOffset + 2);
      sampleRate = buffer.readUInt32LE(chunkDataOffset + 4);
      bitsPerSample = buffer.readUInt16LE(chunkDataOffset + 14);
    } else if (chunkId === 'data') {
      dataOffset = chunkDataOffset;
      dataSize = chunkSize;
      break;
    }

    offset = chunkDataOffset + chunkSize + (chunkSize % 2);
  }

  if (!dataOffset || !dataSize || !sampleRate || !numChannels || !bitsPerSample) {
    return null;
  }

  return { dataOffset, dataSize, sampleRate, numChannels, bitsPerSample };
}

function buildWavHeader(
  dataSize: number,
  sampleRate: number,
  numChannels: number,
  bitsPerSample: number
): Buffer {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}

export function getVoiceKey(language?: string, gender?: string, accent?: string): string {
  // Default values
  const lang = language || 'en';
  const genderVal = gender || 'male';
  const accentVal = accent || (lang === 'en' ? 'US' : lang.toUpperCase());

  // Build voice key: lang-accent-gender
  const key = `${lang}-${accentVal}-${genderVal}`;

  // Return the key if it exists, otherwise default
  return AVAILABLE_VOICES[key] ? key : DEFAULT_VOICE;
}

export async function speak(options: SpeakOptions): Promise<{ outputPath: string; error?: string }> {
  try {
    await ensurePiperEnvironment();

    const { text, speed = 1.0 } = options;
    const voiceKey = options.voice || DEFAULT_VOICE;
    const modelName = AVAILABLE_VOICES[voiceKey] || AVAILABLE_VOICES[DEFAULT_VOICE];

    // Download model if not already present
    await downloadVoiceModel(modelName);

    const modelPath = path.join(getModelDir(), `${modelName}.onnx`);

    if (!fs.existsSync(modelPath)) {
      return { outputPath: '', error: `Model ${modelName} not found` };
    }

    // Generate output path
    const outputPath = options.outputPath || path.join(
      os.tmpdir(),
      `piper-${Date.now()}.wav`
    );

    // Run piper
    const piperArgs = [
      '-m', 'piper',
      '--model', modelPath,
      '--output_file', outputPath,
      '--length_scale', String(1.0 / speed)
    ];

    const proc = spawn(getVenvPython(), piperArgs, {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    // Write text to stdin
    proc.stdin.write(text);
    proc.stdin.end();

    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    return new Promise((resolve) => {
      proc.on('close', (code) => {
        if (code !== 0) {
          resolve({
            outputPath: '',
            error: `Piper failed: ${stderr || `exit code ${code}`}`
          });
          return;
        }

        if (!fs.existsSync(outputPath)) {
          resolve({
            outputPath: '',
            error: 'Output file was not created'
          });
          return;
        }

        resolve({ outputPath });
      });

      proc.on('error', (error) => {
        resolve({
          outputPath: '',
          error: `Failed to run piper: ${error.message}`
        });
      });
    });
  } catch (error: any) {
    return {
      outputPath: '',
      error: `Setup failed: ${error.message}`
    };
  }
}

export async function speakAndPlay(options: SpeakOptions): Promise<{ error?: string }> {
  const result = await speak(options);

  if (result.error) {
    return { error: result.error };
  }

  // Play using afplay (macOS) or other system player
  const playResult = await runCommand('afplay', [result.outputPath], 60000);

  // Clean up temp file
  try {
    fs.unlinkSync(result.outputPath);
  } catch (err) {
    console.warn('Failed to clean up temp audio file:', err);
  }

  if (!playResult.success) {
    return { error: `Failed to play audio: ${playResult.stderr}` };
  }

  return {};
}

export async function speakStreaming(
  options: SpeakOptions,
  handlers: {
    onChunk: (chunk: Buffer) => void;
    onDone?: () => void;
    onError?: (message: string) => void;
    chunkMs?: number;
  }
): Promise<{ error?: string }> {
  try {
    await ensurePiperEnvironment();

    const { text, speed = 1.0 } = options;
    const voiceKey = options.voice || DEFAULT_VOICE;
    const modelName = AVAILABLE_VOICES[voiceKey] || AVAILABLE_VOICES[DEFAULT_VOICE];

    await downloadVoiceModel(modelName);

    const modelPath = path.join(getModelDir(), `${modelName}.onnx`);

    if (!fs.existsSync(modelPath)) {
      return { error: `Model ${modelName} not found` };
    }

    const piperArgs = [
      '-m',
      'piper',
      '--model',
      modelPath,
      '--output_file',
      '-',
      '--length_scale',
      String(1.0 / speed),
    ];

    const proc = spawn(getVenvPython(), piperArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    proc.stdin.write(text);
    proc.stdin.end();

    let stderr = '';
    let headerBuffer = Buffer.alloc(0);
    let audioBuffer = Buffer.alloc(0);
    let wavInfo: WavInfo | null = null;
    let chunkSize = 0;
    const desiredChunkMs = handlers.chunkMs ?? 160;

    const flushChunks = () => {
      if (!wavInfo || chunkSize === 0) {
        return;
      }
      while (audioBuffer.length >= chunkSize) {
        const slice = audioBuffer.subarray(0, chunkSize);
        audioBuffer = audioBuffer.subarray(chunkSize);
        const header = buildWavHeader(
          slice.length,
          wavInfo.sampleRate,
          wavInfo.numChannels,
          wavInfo.bitsPerSample
        );
        handlers.onChunk(Buffer.concat([header, slice]));
      }
    };

    proc.stdout.on('data', chunk => {
      if (!wavInfo) {
        headerBuffer = Buffer.concat([headerBuffer, chunk]);
        const parsed = parseWavInfo(headerBuffer);
        if (parsed) {
          wavInfo = parsed;
          const bytesPerMs =
            (parsed.sampleRate * parsed.numChannels * (parsed.bitsPerSample / 8)) / 1000;
          chunkSize = Math.max(1, Math.floor(bytesPerMs * desiredChunkMs));
          const dataStart = parsed.dataOffset;
          if (headerBuffer.length > dataStart) {
            audioBuffer = Buffer.concat([audioBuffer, headerBuffer.subarray(dataStart)]);
          }
          headerBuffer = Buffer.alloc(0);
          flushChunks();
        }
        return;
      }

      audioBuffer = Buffer.concat([audioBuffer, chunk]);
      flushChunks();
    });

    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });

    return await new Promise(resolve => {
      proc.on('close', code => {
        if (code !== 0) {
          const message = stderr || `exit code ${code}`;
          handlers.onError?.(message);
          resolve({ error: `Piper failed: ${message}` });
          return;
        }
        if (wavInfo && audioBuffer.length > 0) {
          const header = buildWavHeader(
            audioBuffer.length,
            wavInfo.sampleRate,
            wavInfo.numChannels,
            wavInfo.bitsPerSample
          );
          handlers.onChunk(Buffer.concat([header, audioBuffer]));
        }
        handlers.onDone?.();
        resolve({});
      });

      proc.on('error', error => {
        const message = error.message;
        handlers.onError?.(message);
        resolve({ error: `Failed to run piper: ${message}` });
      });
    });
  } catch (error: any) {
    const message = error.message || 'Streaming setup failed';
    handlers.onError?.(message);
    return { error: `Setup failed: ${message}` };
  }
}

export function warmupPiperEnvironment(): void {
  if (backgroundWarmupScheduled) {
    return;
  }

  backgroundWarmupScheduled = true;

  const kickOff = async () => {
    try {
      await ensurePiperEnvironment();
    } catch (error) {
      backgroundWarmupScheduled = false;
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
      console.warn(`⚠️ [PiperBridge] Background warmup failed: ${message}`);
    }
  };

  setTimeout(() => {
    void kickOff();
  }, 0);
}
