import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const VENV_DIR = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'piper-tts');
const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python3');
const MODEL_DIR = path.join(VENV_DIR, 'models');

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

async function ensurePiperEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready
  if (fs.existsSync(VENV_PYTHON)) {
    const checkResult = await runCommand(VENV_PYTHON, ['-c', 'import piper']);
    if (checkResult.success) {
      return; // Environment is ready
    }
  }

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Piper TTS environment...');

      // Find system Python
      const systemPython = process.env.PYTHON3 || 'python3';

      // Verify Python is available
      const pythonCheck = await runCommand(systemPython, ['--version']);
      if (!pythonCheck.success) {
        throw new Error(`Python not found. Please install Python 3.8+ (tried: ${systemPython})`);
      }

      // Create venv directory
      fs.mkdirSync(VENV_DIR, { recursive: true });

      // Create virtual environment
      console.log('📦 Creating virtual environment...');
      const venvResult = await runCommand(systemPython, ['-m', 'venv', VENV_DIR]);
      if (!venvResult.success) {
        throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
      }

      // Install piper-tts
      console.log('📥 Installing piper-tts (this may take a minute)...');
      const installResult = await runCommand(
        VENV_PYTHON,
        ['-m', 'pip', 'install', '--quiet', 'piper-tts']
      );

      if (!installResult.success) {
        throw new Error(`Failed to install piper-tts: ${installResult.stderr}`);
      }

      // Verify installation
      const verifyResult = await runCommand(VENV_PYTHON, ['-c', 'import piper']);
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
  fs.mkdirSync(MODEL_DIR, { recursive: true });

  const modelPath = path.join(MODEL_DIR, `${modelName}.onnx`);
  const configPath = path.join(MODEL_DIR, `${modelName}.onnx.json`);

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

    const modelPath = path.join(MODEL_DIR, `${modelName}.onnx`);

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

    const proc = spawn(VENV_PYTHON, piperArgs, {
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
